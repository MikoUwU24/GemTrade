import itertools
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import pyarrow.parquet as pq

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, Tick
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.marketdata.parquet_ticks import TICK_SCHEMA, read_ticks_parquet

ALLOWED_SPEEDS = (1, 10, 60)
MAX_WAIT_SECONDS = 5.0
REQUIRED_COLUMNS = ("v", "src", "sym", "ts", "px", "vol", "side")
MS_PER_SECOND = 1000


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


def run_replay(
    ticks: Sequence[Tick],
    bus: ReplayBus,
    clock: ReplayClock,
    *,
    speed: int,
    market: str | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> ReplayReport:
    waits = replay_waits([tick.ts for tick in ticks], speed)
    started = time.monotonic()
    session_market = market or ticks[0].sym.split(":", 1)[0]
    bus.publish_sys(_session(session_market, "CONT", ticks[0].ts))
    last_second = -1
    clock_events = 0
    for tick, wait in zip(ticks, waits, strict=True):
        if wait > 0:
            sleep(wait)
        clock.advance_to(tick.ts)
        second = int(clock.now().timestamp())
        if second != last_second:
            bus.publish_sys(ClockEvent(v=1, kind="clock", ts=second * MS_PER_SECOND))
            clock_events += 1
            last_second = second
        bus.publish_tick(tick)
    closed_ts = int(clock.now().timestamp() * MS_PER_SECOND)
    bus.publish_sys(_session(session_market, "CLOSED", closed_ts))
    return ReplayReport(len(ticks), clock_events, time.monotonic() - started)


def _session(market: str, phase: str, ts: int) -> SessionEvent:
    return SessionEvent.model_validate(
        {"v": 1, "kind": "session", "market": market, "phase": phase, "ts": ts}
    )
