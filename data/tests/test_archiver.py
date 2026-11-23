import datetime
import os
from pathlib import Path

import pytest
import redis

from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.marketdata.bus import TICK_STREAM, TickBus
from gemtrade_data.marketdata.clock import LiveClock
from gemtrade_data.marketdata.parquet_ticks import read_ticks_parquet
from gemtrade_data.realtime import archiver as archiver_module
from gemtrade_data.realtime.archiver import (
    GROUP,
    ArchiverOptions,
    TickArchiver,
    run_archiver,
)

VN = datetime.timezone(datetime.timedelta(hours=7))
FIVE_MINUTES_MS = 300_000


def _ms(hour: int, minute: int, day: int = 24) -> int:
    return int(datetime.datetime(2026, 11, day, hour, minute, tzinfo=VN).timestamp() * 1000)


def _tick(ts: int, src: str = "replay", px: int = 1000) -> Tick:
    return Tick(v=1, src=src, sym="FPT", ts=ts, px=px, vol=10, side=Side.B, seq=None)


def _parquet_files(root: Path) -> list[Path]:
    return sorted(root.rglob("*.parquet"))


def test_flushes_at_row_limit(tmp_path: Path) -> None:
    archiver = TickArchiver(tmp_path, max_rows=50_000)
    base = _ms(9, 15)
    for index in range(49_999):
        archiver.add(f"{base + index}-0", _tick(base + index))
    assert not archiver.should_flush(0)
    archiver.add(f"{base + 49_999}-0", _tick(base + 49_999))
    assert archiver.should_flush(0)


def test_flushes_after_max_age(tmp_path: Path) -> None:
    archiver = TickArchiver(tmp_path)
    for index in range(10):
        archiver.add(f"{index + 1}-0", _tick(_ms(9, 15) + index))
    assert not archiver.should_flush(1_000)
    assert not archiver.should_flush(1_000 + FIVE_MINUTES_MS - 1)
    assert archiver.should_flush(1_000 + FIVE_MINUTES_MS)


def test_empty_buffer_never_flushes(tmp_path: Path) -> None:
    assert not TickArchiver(tmp_path).should_flush(10**12)


def test_splits_files_by_source_and_vietnam_date(tmp_path: Path) -> None:
    archiver = TickArchiver(tmp_path)
    archiver.add("1-0", _tick(_ms(23, 59)))
    archiver.add("2-0", _tick(_ms(0, 1, day=25)))
    archiver.add("3-0", _tick(_ms(0, 2, day=25), src="dnse"))
    paths = archiver.flush()
    assert len(paths) == 3
    names = {path.relative_to(tmp_path).as_posix() for path in paths}
    assert names == {
        "replay/ticks/dt=2026-11-24/1_0-1_0.parquet",
        "replay/ticks/dt=2026-11-25/2_0-2_0.parquet",
        "dnse/ticks/dt=2026-11-25/3_0-3_0.parquet",
    }
    assert archiver.flushed_entry_ids == ["1-0", "2-0", "3-0"]
    assert archiver.buffered_rows == 0


def test_file_round_trips_through_read_ticks(tmp_path: Path) -> None:
    ticks = [_tick(_ms(9, 15) + index, px=1000 + index) for index in range(5)]
    archiver = TickArchiver(tmp_path)
    for index, tick in enumerate(ticks):
        archiver.add(f"{10 + index}-0", tick)
    (path,) = archiver.flush()
    assert path.name == "10_0-14_0.parquet"
    assert read_ticks_parquet(path) == ticks
    assert not list(tmp_path.rglob("*.tmp"))


def test_failed_replace_keeps_buffer_and_leaves_no_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    archiver = TickArchiver(tmp_path)
    archiver.add("1-0", _tick(_ms(9, 15)))

    def broken_replace(src: object, dst: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", broken_replace)
    with pytest.raises(OSError):
        archiver.flush()
    assert archiver.buffered_rows == 1
    assert archiver.flushed_entry_ids == []
    assert not list(tmp_path.rglob("*.parquet"))
    assert not list(tmp_path.rglob("*.tmp"))
    monkeypatch.undo()
    assert len(archiver.flush()) == 1


def test_remove_stale_tmp_only_touches_tmp_files(tmp_path: Path) -> None:
    day_dir = tmp_path / "replay" / "ticks" / "dt=2026-11-24"
    day_dir.mkdir(parents=True)
    (day_dir / "1_0-2_0.parquet.tmp").write_bytes(b"partial")
    keep = day_dir / "0_0-0_0.parquet"
    keep.write_bytes(b"x")
    assert TickArchiver(tmp_path).remove_stale_tmp() == 1
    assert [path.name for path in day_dir.iterdir()] == [keep.name]


def test_first_write_fsyncs_every_new_directory_up_to_root(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    synced: list[Path] = []
    monkeypatch.setattr(archiver_module, "_fsync_directory", synced.append)
    archiver = TickArchiver(tmp_path)
    archiver.add("1-0", _tick(_ms(9, 15)))
    archiver.flush()
    day_dir = tmp_path / "replay" / "ticks" / "dt=2026-11-24"
    assert {day_dir, day_dir.parent, day_dir.parent.parent, tmp_path} <= set(synced)


def test_ack_entries_chunks_ids() -> None:
    class RecordingClient:
        def __init__(self) -> None:
            self.sizes: list[int] = []

        def xack(self, stream: str, group: str, *ids: str) -> None:
            self.sizes.append(len(ids))

    client = RecordingClient()
    archiver_module.ack_entries(client, [f"{n}-0" for n in range(2_500)])  # type: ignore[arg-type]
    assert client.sizes == [1000, 1000, 500]


def _publish(valkey: redis.Redis, ticks: list[Tick]) -> list[str]:
    bus = TickBus(valkey, approximate=False)
    return [bus.publish_tick(tick) for tick in ticks]


def _run_until_idle(valkey: redis.Redis, archiver: TickArchiver, consumer: str) -> None:
    """Runs the loop until a few empty reads in a row, then stops (final flush included)."""
    calls = 0

    def should_stop() -> bool:
        nonlocal calls
        calls += 1
        return calls > 4

    run_archiver(
        valkey,
        archiver,
        LiveClock(),
        ArchiverOptions(consumer=consumer, block_ms=50, retry_delay_s=0),
        should_stop,
    )


def _pending_count(valkey: redis.Redis) -> int:
    return int(valkey.xpending(TICK_STREAM, GROUP)["pending"])


@pytest.mark.redis
def test_run_archiver_acks_after_file_is_written(valkey: redis.Redis, tmp_path: Path) -> None:
    valkey.xgroup_create(TICK_STREAM, GROUP, id="$", mkstream=True)
    ticks = [_tick(_ms(9, 15) + index, px=1000 + index) for index in range(7)]
    _publish(valkey, ticks)
    _run_until_idle(valkey, TickArchiver(tmp_path, max_age_ms=0), "a1")
    assert _pending_count(valkey) == 0
    (path,) = _parquet_files(tmp_path)
    assert read_ticks_parquet(path) == ticks


@pytest.mark.redis
def test_crash_before_file_written_does_not_ack_and_rerun_writes_everything(
    valkey: redis.Redis, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    valkey.xgroup_create(TICK_STREAM, GROUP, id="$", mkstream=True)
    ticks = [_tick(_ms(9, 15) + index, px=1000 + index) for index in range(7)]
    _publish(valkey, ticks)

    def broken_replace(src: object, dst: object) -> None:
        raise OSError("killed mid-flush")

    monkeypatch.setattr(os, "replace", broken_replace)
    with pytest.raises(OSError, match="killed mid-flush"):
        _run_until_idle(valkey, TickArchiver(tmp_path, max_age_ms=0), "a1")
    assert _pending_count(valkey) == 7
    assert not list(tmp_path.rglob("*.parquet"))
    assert not list(tmp_path.rglob("*.tmp"))

    monkeypatch.undo()
    _run_until_idle(valkey, TickArchiver(tmp_path, max_age_ms=0), "a1")
    assert _pending_count(valkey) == 0
    (path,) = _parquet_files(tmp_path)
    assert read_ticks_parquet(path) == ticks


@pytest.mark.redis
def test_malformed_entry_is_acked_and_skipped(valkey: redis.Redis, tmp_path: Path) -> None:
    valkey.xgroup_create(TICK_STREAM, GROUP, id="$", mkstream=True)
    valkey.xadd(TICK_STREAM, {"v": "1", "sym": "FPT"})
    good = _tick(_ms(9, 15))
    _publish(valkey, [good])
    _run_until_idle(valkey, TickArchiver(tmp_path, max_age_ms=0), "a1")
    assert _pending_count(valkey) == 0
    (path,) = _parquet_files(tmp_path)
    assert read_ticks_parquet(path) == [good]


@pytest.mark.redis
def test_persistent_flush_failure_stops_the_archiver_with_entries_pending(
    valkey: redis.Redis, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    valkey.xgroup_create(TICK_STREAM, GROUP, id="$", mkstream=True)
    _publish(valkey, [_tick(_ms(9, 15) + index) for index in range(4)])

    def broken_replace(src: object, dst: object) -> None:
        raise OSError("disk gone")

    monkeypatch.setattr(os, "replace", broken_replace)
    options = ArchiverOptions(consumer="a1", block_ms=50, retry_delay_s=0)
    with pytest.raises(OSError, match="disk gone"):
        run_archiver(valkey, TickArchiver(tmp_path, max_age_ms=0), LiveClock(), options)
    assert _pending_count(valkey) == 4


@pytest.mark.redis
def test_reading_pauses_while_buffer_is_over_max_rows(
    valkey: redis.Redis, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    valkey.xgroup_create(TICK_STREAM, GROUP, id="$", mkstream=True)
    _publish(valkey, [_tick(_ms(9, 15) + index) for index in range(10)])

    def broken_replace(src: object, dst: object) -> None:
        raise OSError("disk gone")

    monkeypatch.setattr(os, "replace", broken_replace)
    archiver = TickArchiver(tmp_path, max_rows=3)
    options = ArchiverOptions(consumer="a1", batch_size=2, block_ms=50, retry_delay_s=0)
    with pytest.raises(OSError):
        run_archiver(valkey, archiver, LiveClock(), options)
    assert archiver.buffered_rows == 4
