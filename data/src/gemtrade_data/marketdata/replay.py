import itertools
import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import pyarrow.parquet as pq

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, Tick
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.marketdata.parquet_ticks import (
    TICK_SCHEMA,
    read_ticks_parquet,
    write_ticks_parquet,
)

ALLOWED_SPEEDS = (1, 10, 60)
MAX_WAIT_SECONDS = 5.0
REQUIRED_COLUMNS = ("v", "src", "sym", "ts", "px", "vol", "side")
MS_PER_SECOND = 1000
# VN recordings (DNSE) carry bare symbols; their session hours are HOSE's (session_hours).
DEFAULT_VN_MARKET = "HOSE"
MARKET_SEPARATOR = ":"
PARQUET_GLOB = "*.parquet"

logger = logging.getLogger(__name__)


class ReplayBus(Protocol):
    def publish_tick(self, tick: Tick) -> str: ...

    def publish_sys(self, message: SessionEvent | ClockEvent) -> int: ...


@dataclass(frozen=True)
class ReplayReport:
    ticks_published: int
    clock_events: int
    wall_seconds: float


def replay_waits(
    ts_list: Sequence[int], speed: int, max_wait_s: float = MAX_WAIT_SECONDS
) -> list[float]:
    """Wall-clock wait before each tick; 0 for the first, and for duplicate or backwards ts."""
    if speed not in ALLOWED_SPEEDS:
        raise ValueError(f"speed must be one of {ALLOWED_SPEEDS}, got {speed}")
    waits = [0.0]
    for previous, current in itertools.pairwise(ts_list):
        gap_s = max(current - previous, 0) / MS_PER_SECOND / speed
        waits.append(min(gap_s, max_wait_s))
    return waits[: len(ts_list)]


def load_replay_ticks(path: Path) -> list[Tick]:
    missing = [name for name in REQUIRED_COLUMNS if name not in pq.read_schema(path).names]
    if missing:
        raise ValueError(
            f"replay file {path} is missing column(s) {missing}; expected {TICK_SCHEMA.names}"
        )
    ticks = read_ticks_parquet(path)
    if not ticks:
        raise ValueError(f"replay file {path} is empty; record ticks first with `md record`")
    return ticks


def default_replay_market(ticks: Sequence[Tick]) -> str:
    """SessionEvent market for a recording: the symbol prefix (`BINANCE:BTCUSDT`), or HOSE
    when the symbols are bare VN instruments (`FPT`)."""
    prefixed = next((tick.sym for tick in ticks if MARKET_SEPARATOR in tick.sym), None)
    return prefixed.split(MARKET_SEPARATOR, 1)[0] if prefixed else DEFAULT_VN_MARKET


def build_replay_file(day_dir: Path, out: Path) -> int:
    """One replay file from an archiver day directory (`.../{src}/ticks/dt=YYYY-MM-DD`).

    Archive files are per flush, so they are merged, ordered by event time (then `seq`), and a
    trade archived twice (same `(sym, seq)`, e.g. after an ingestor restart) is kept once.
    Ticks without `seq` or without volume (index snapshots) are all kept. Returns the number
    of ticks written.
    """
    files = sorted(day_dir.glob(PARQUET_GLOB))
    if not files:
        raise ValueError(
            f"no archived ticks in {day_dir}; check --src/--date and BRONZE_URI "
            "(the archiver writes {bronze}/bronze/{src}/ticks/dt=YYYY-MM-DD/)"
        )
    ticks = [tick for path in files for tick in read_ticks_parquet(path)]
    ticks.sort(key=lambda tick: (tick.ts, tick.seq or 0))
    seen: set[tuple[str, int]] = set()
    unique: list[Tick] = []
    for tick in ticks:
        # Snapshots without volume (index ticks) repeat the cumulative `seq` legitimately.
        if tick.seq is not None and tick.vol > 0:
            key = (tick.sym, tick.seq)
            if key in seen:
                continue
            seen.add(key)
        unique.append(tick)
    write_ticks_parquet(out, unique)
    return len(unique)


def run_replay(
    ticks: Sequence[Tick],
    bus: ReplayBus,
    clock: ReplayClock,
    *,
    speed: int,
    market: str | None = None,
    sleep: Callable[[float], None] = time.sleep,
    monotonic: Callable[[], float] = time.monotonic,
) -> ReplayReport:
    waits = replay_waits([tick.ts for tick in ticks], speed)
    start = monotonic()
    session_market = market or default_replay_market(ticks)
    # CLOSED reads the clock, so it must already sit at the first tick if replay fails early.
    clock.advance_to(ticks[0].ts)
    bus.publish_sys(_session(session_market, "CONT", ticks[0].ts))
    clock_events = 0
    failed = True
    try:
        clock_events = _publish_paced(ticks, waits, bus, clock, start, sleep, monotonic)
        failed = False
    finally:
        closed = _session(session_market, "CLOSED", int(clock.now().timestamp() * MS_PER_SECOND))
        if failed:
            # The original error is the one the operator needs; do not mask it.
            try:
                bus.publish_sys(closed)
            except Exception:
                logger.exception("could not publish CLOSED session event after a failed replay")
        else:
            bus.publish_sys(closed)
    return ReplayReport(len(ticks), clock_events, monotonic() - start)


def _publish_paced(
    ticks: Sequence[Tick],
    waits: Sequence[float],
    bus: ReplayBus,
    clock: ReplayClock,
    start: float,
    sleep: Callable[[float], None],
    monotonic: Callable[[], float],
) -> int:
    # Pace against a wall-clock schedule so publish latency does not accumulate as drift.
    scheduled = 0.0
    last_second = -1
    clock_events = 0
    for tick, wait in zip(ticks, waits, strict=True):
        scheduled += wait
        delay = start + scheduled - monotonic()
        if delay > 0:
            sleep(delay)
        clock.advance_to(tick.ts)
        second = int(clock.now().timestamp())
        if second != last_second:
            bus.publish_sys(ClockEvent(v=1, kind="clock", ts=second * MS_PER_SECOND))
            clock_events += 1
            last_second = second
        bus.publish_tick(tick)
    return clock_events


def _session(market: str, phase: str, ts: int) -> SessionEvent:
    return SessionEvent.model_validate(
        {"v": 1, "kind": "session", "market": market, "phase": phase, "ts": ts}
    )
