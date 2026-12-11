import datetime
import logging
import os
import time
from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

import pyarrow.parquet as pq
import pydantic
import redis

from gemtrade_data.contracts._generated import Tick
from gemtrade_data.marketdata.bus import TICK_STREAM
from gemtrade_data.marketdata.clock import VIETNAM_TZ, MarketClock
from gemtrade_data.marketdata.parquet_ticks import ticks_table
from gemtrade_data.realtime.stream_entries import (
    StreamEntries,
    ensure_group,
    parse_tick,
    read_group,
    stream_id_key,
)

logger = logging.getLogger(__name__)

GROUP = "archiver"
TICKS_DATASET = "ticks"
DEFAULT_MAX_ROWS = 50_000
DEFAULT_MAX_AGE_MS = 300_000
MS_PER_SECOND = 1000
TMP_SUFFIX = ".tmp"
ACK_CHUNK_SIZE = 1000
_READ_PENDING = "0"
_READ_NEW = ">"


@dataclass(frozen=True)
class _Buffered:
    entry_id: str
    tick: Tick


class TickArchiver:
    """Buffers ticks and writes one Parquet file per (source, VN trading date).

    Layout: `{bronze_dir}/{src}/ticks/dt={YYYY-MM-DD}/{first_id}-{last_id}.parquet`, where the
    stream ids have `-` replaced by `_` so the only `-` separates the two ids. A flush is
    all-or-nothing for its buffer: if any file fails, nothing is released, and the retry
    writes the same (or a superset) range. Duplicates across files are fine (silver
    dedupes); a lost tick is not.
    """

    def __init__(
        self,
        bronze_dir: Path,
        max_rows: int = DEFAULT_MAX_ROWS,
        max_age_ms: int = DEFAULT_MAX_AGE_MS,
    ) -> None:
        self._bronze_dir = bronze_dir
        self._max_rows = max_rows
        self._max_age_ms = max_age_ms
        self._buffer: list[_Buffered] = []
        self._buffered_since_ms: int | None = None
        self._flushed_entry_ids: list[str] = []

    @property
    def buffered_rows(self) -> int:
        return len(self._buffer)

    @property
    def is_full(self) -> bool:
        return len(self._buffer) >= self._max_rows

    @property
    def flushed_entry_ids(self) -> list[str]:
        """Entry ids made durable by the last successful `flush()`: safe to XACK."""
        return list(self._flushed_entry_ids)

    def add(self, entry_id: str, tick: Tick) -> None:
        self._buffer.append(_Buffered(entry_id, tick))

    def should_flush(self, now_ms: int) -> bool:
        if not self._buffer:
            return False
        if len(self._buffer) >= self._max_rows:
            return True
        if self._buffered_since_ms is None:
            # Age counts from the first time the buffer is seen non-empty, not per tick.
            self._buffered_since_ms = now_ms
        return now_ms - self._buffered_since_ms >= self._max_age_ms

    def flush(self) -> list[Path]:
        groups: dict[tuple[str, datetime.date], list[_Buffered]] = defaultdict(list)
        for item in self._buffer:
            groups[(item.tick.src, _vn_date(item.tick.ts))].append(item)
        paths = [self._write_file(src, day, items) for (src, day), items in groups.items()]
        self._flushed_entry_ids = [item.entry_id for item in self._buffer]
        self._buffer = []
        self._buffered_since_ms = None
        return paths

    def remove_stale_tmp(self) -> int:
        """Drops `*.tmp` files a crashed flush left behind; they are never data."""
        stale = list(self._bronze_dir.glob(f"*/{TICKS_DATASET}/dt=*/*{TMP_SUFFIX}"))
        for path in stale:
            path.unlink(missing_ok=True)
        logger.info("removed %d stale %s files under %s", len(stale), TMP_SUFFIX, self._bronze_dir)
        return len(stale)

    def _write_file(self, src: str, day: datetime.date, items: list[_Buffered]) -> Path:
        ordered = sorted(items, key=lambda item: stream_id_key(item.entry_id))
        name = f"{_file_id(ordered[0].entry_id)}-{_file_id(ordered[-1].entry_id)}.parquet"
        target_dir = self._bronze_dir / src / TICKS_DATASET / f"dt={day.isoformat()}"
        target_dir.mkdir(parents=True, exist_ok=True)
        target = target_dir / name
        tmp = target.with_name(target.name + TMP_SUFFIX)
        try:
            with tmp.open("wb") as handle:
                pq.write_table(ticks_table([item.tick for item in ordered]), handle)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, target)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
        self._fsync_chain(target_dir)
        return target

    def _fsync_chain(self, directory: Path) -> None:
        # mkdir(parents=True) may have created several levels; each new entry lives in its
        # parent, so every level up to the root must be synced or a first flush can vanish.
        while True:
            _fsync_directory(directory)
            if directory == self._bronze_dir or directory == directory.parent:
                return
            directory = directory.parent


def _file_id(entry_id: str) -> str:
    return entry_id.replace("-", "_")


def _vn_date(ts_ms: int) -> datetime.date:
    return datetime.datetime.fromtimestamp(ts_ms / MS_PER_SECOND, tz=VIETNAM_TZ).date()


def _fsync_directory(directory: Path) -> None:
    # Makes the rename itself durable; without it a power cut can lose a file we acked.
    # Windows cannot open a directory as a file and NTFS journals the rename itself;
    # production runs Linux.
    if os.name == "nt":
        return
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@dataclass(frozen=True)
class ArchiverOptions:
    consumer: str = "archiver-1"
    batch_size: int = 1000
    block_ms: int = 1000
    max_flush_failures: int = 3
    retry_delay_s: float = 1.0


def run_archiver(
    client: redis.Redis,
    archiver: TickArchiver,
    clock: MarketClock,
    options: ArchiverOptions | None = None,
    should_stop: Callable[[], bool] = lambda: False,
) -> None:
    """Read group `archiver` until `should_stop()`; XACK only entries already on disk.

    Starts with this consumer's pending entries (a crashed run's unwritten ticks), then new
    ones. A failed flush keeps the buffer and is retried; Valkey errors propagate so the
    supervisor restarts us.
    """
    opts = options or ArchiverOptions()
    ensure_group(client, GROUP)
    cursor = _READ_PENDING
    failures = 0
    while not should_stop():
        # A full buffer means flushing is failing; reading more would only grow it until
        # Valkey trims entries we have not archived.
        if not archiver.is_full:
            entries = read_group(
                client,
                GROUP,
                opts.consumer,
                cursor,
                opts.batch_size,
                None if cursor != _READ_NEW else opts.block_ms,
            )
            if cursor != _READ_NEW:
                # Pending entries stay pending until flushed, so advance past what was read.
                cursor = entries[-1][0] if entries else _READ_NEW
            _buffer_entries(client, archiver, entries)
        if archiver.should_flush(_now_ms(clock)):
            failures = _flush_with_retry_budget(client, archiver, failures, opts)
    if archiver.buffered_rows:
        # Final flush on stop (SIGTERM): a failure exits non-zero, entries stay pending.
        _flush_and_ack(client, archiver)


def _buffer_entries(client: redis.Redis, archiver: TickArchiver, entries: StreamEntries) -> None:
    unusable: list[str] = []
    for entry_id, fields in entries:
        if not fields:
            logger.warning("md:ticks entry %s was trimmed before archiving; skipped", entry_id)
            unusable.append(entry_id)
            continue
        try:
            archiver.add(entry_id, parse_tick(fields))
        except (ValueError, pydantic.ValidationError):
            logger.exception("malformed md:ticks entry %s skipped: %s", entry_id, dict(fields))
            unusable.append(entry_id)
    if unusable:
        ack_entries(client, unusable)


def _flush_with_retry_budget(
    client: redis.Redis, archiver: TickArchiver, failures: int, opts: ArchiverOptions
) -> int:
    """Returns the consecutive failure count; re-raises once it reaches the budget so the
    supervisor restarts us and the next start resumes from the pending entries."""
    try:
        _flush_and_ack(client, archiver)
    except Exception:
        failures += 1
        logger.exception(
            "bronze tick flush failed (%d/%d); %d rows stay buffered",
            failures,
            opts.max_flush_failures,
            archiver.buffered_rows,
        )
        if failures >= opts.max_flush_failures:
            raise
        time.sleep(opts.retry_delay_s)
        return failures
    return 0


def _flush_and_ack(client: redis.Redis, archiver: TickArchiver) -> None:
    paths = archiver.flush()
    ids = archiver.flushed_entry_ids
    ack_entries(client, ids)
    logger.info("archived %d ticks into %d files", len(ids), len(paths))


def ack_entries(client: redis.Redis, entry_ids: Sequence[str]) -> None:
    for start in range(0, len(entry_ids), ACK_CHUNK_SIZE):
        client.xack(TICK_STREAM, GROUP, *entry_ids[start : start + ACK_CHUNK_SIZE])


def _now_ms(clock: MarketClock) -> int:
    return int(clock.now().timestamp() * MS_PER_SECOND)
