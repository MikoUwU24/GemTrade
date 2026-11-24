import asyncio
import contextlib
import datetime
import time
from collections.abc import AsyncIterator, Sequence

import pytest
import redis

from gemtrade_data.contracts._generated import (
    ClockEvent,
    Phase,
    SessionEvent,
    Side,
    SourceSwitchEvent,
    Tick,
)
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.session_hours import always_in_session
from gemtrade_data.realtime.sources import SourceItem

NOW = datetime.datetime(2026, 11, 23, 3, 0, tzinfo=datetime.UTC)
BENCH_TICKS = 30_000
MIN_TICKS_PER_SECOND = 3_000


class FixedClock:
    def now(self) -> datetime.datetime:
        return NOW

    def trading_date(self) -> datetime.date:
        return NOW.date()


class SpyBus:
    def __init__(self) -> None:
        self.log: list[tuple[str, int]] = []
        self.batches: list[int] = []

    def publish_ticks(self, ticks: Sequence[Tick], seq_marks: object = None) -> list[str]:
        self.batches.append(len(ticks))
        self.log.extend(("tick", tick.px) for tick in ticks)
        return [str(index) for index in range(len(ticks))]

    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int:
        self.log.append(("sys", message.ts))
        return 1

    def set_active_source(self, name: str, ts: int) -> None:
        del name, ts


class BurstSource:
    """Yields items back to back, handing control to the loop only every `yield_every` items."""

    def __init__(
        self,
        items: Sequence[SourceItem],
        yield_every: int = 1,
        *,
        name: str = "primary",
        authoritative_sessions: bool = True,
    ) -> None:
        self.name = name
        self.authoritative_sessions = authoritative_sessions
        self._items = items
        self._yield_every = yield_every

    async def stream(self) -> AsyncIterator[SourceItem]:
        for index, item in enumerate(self._items):
            yield item
            if index % self._yield_every == 0:
                await asyncio.sleep(0)
        await asyncio.sleep(3600)


def _tick(index: int) -> Tick:
    return Tick(v=1, src="primary", sym="FPT", ts=1_000 + index, px=index, vol=1, side=Side.B)


def _run(source: BurstSource, bus: object, timeout_s: float) -> None:
    async def go() -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(
                run_ingestor(
                    [source],
                    FailoverController("primary", None),
                    bus,  # type: ignore[arg-type]  # SpyBus / TickBus both satisfy IngestBus
                    FixedClock(),
                    session=always_in_session,
                    check_interval_s=0.01,
                ),
                timeout=timeout_s,
            )

    asyncio.run(go())


def test_ticks_are_published_in_batches_in_order() -> None:
    bus = SpyBus()
    _run(BurstSource([_tick(i) for i in range(1_000)]), bus, timeout_s=0.5)
    assert [px for kind, px in bus.log] == list(range(1_000))
    assert len(bus.batches) < 100


def test_pending_ticks_are_flushed_before_a_session_event() -> None:
    session = SessionEvent(v=1, kind="session", market="HOSE", phase=Phase.CLOSED, ts=999)
    items: list[SourceItem] = [_tick(1), _tick(2), session, _tick(3)]
    bus = SpyBus()
    _run(BurstSource(items, yield_every=100), bus, timeout_s=0.3)
    assert bus.log == [("tick", 1), ("tick", 2), ("sys", 999), ("tick", 3)]


@pytest.mark.redis
def test_ingestor_publishes_at_least_3000_ticks_per_second_to_valkey(
    valkey: redis.Redis,
) -> None:
    ticks = [_tick(i) for i in range(BENCH_TICKS)]
    bus = TickBus(valkey, maxlen=BENCH_TICKS * 2, approximate=True)
    source = BurstSource(ticks, yield_every=1)

    async def go() -> float:
        task = asyncio.create_task(
            run_ingestor(
                [source],
                FailoverController("primary", None),
                bus,
                FixedClock(),
                session=always_in_session,
            )
        )
        started = time.perf_counter()
        while valkey.xlen("md:ticks") < BENCH_TICKS:
            await asyncio.sleep(0.01)
        elapsed = time.perf_counter() - started
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        return elapsed

    elapsed = asyncio.run(go())
    rate = BENCH_TICKS / elapsed
    print(f"ingestor -> valkey: {BENCH_TICKS} ticks in {elapsed:.2f}s = {rate:,.0f} ticks/s")
    assert rate >= MIN_TICKS_PER_SECOND


def _phase(market: str, phase: Phase, ts: int) -> SessionEvent:
    return SessionEvent(v=1, kind="session", market=market, phase=phase, ts=ts)


def test_repeated_phase_per_market_is_published_once() -> None:
    items: list[SourceItem] = [
        _phase("HOSE", Phase.CONT, 1),
        _phase("HOSE", Phase.CONT, 2),
        _phase("HNX", Phase.CONT, 3),
        _phase("HOSE", Phase.BREAK, 4),
        _phase("HOSE", Phase.CONT, 5),
    ]
    bus = SpyBus()
    _run(BurstSource(items), bus, timeout_s=0.3)
    assert bus.log == [("sys", 1), ("sys", 3), ("sys", 4), ("sys", 5)]


class FailingFlushBus(SpyBus):
    def publish_ticks(self, ticks: Sequence[Tick], seq_marks: object = None) -> list[str]:
        raise ConnectionError("valkey gone")


def test_failing_flush_during_cancellation_does_not_mask_it() -> None:
    async def go() -> None:
        task = asyncio.create_task(
            run_ingestor(
                [BurstSource([_tick(1)])],
                FailoverController("primary", None),
                FailingFlushBus(),
                FixedClock(),
                session=always_in_session,
                flush_interval_s=3600,
            )
        )
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(go())


def test_session_event_older_than_the_last_published_for_its_market_is_ignored() -> None:
    """A REST seed answered just before a pushed transition must not roll the phase back."""
    items: list[SourceItem] = [
        _phase("HOSE", Phase.BREAK, 100),  # 11:30 seed
        _phase("HOSE", Phase.CONT, 200),  # 13:00 pushed AW9
        _phase("HOSE", Phase.BREAK, 100),  # stale REST snapshot
        _phase("HNX", Phase.CONT, 50),  # other market keeps its own clock
        _phase("HOSE", Phase.ATC, 300),
    ]
    bus = SpyBus()
    _run(BurstSource(items), bus, timeout_s=0.3)
    assert bus.log == [("sys", 100), ("sys", 200), ("sys", 50), ("sys", 300)]


def _run_pair(primary: BurstSource, standby: BurstSource, bus: SpyBus) -> None:
    async def go() -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(
                run_ingestor(
                    [primary, standby],
                    FailoverController(primary.name, standby.name),
                    bus,
                    FixedClock(),
                    session=always_in_session,
                    check_interval_s=0.01,
                ),
                timeout=0.3,
            )

    asyncio.run(go())


def test_replay_standby_sessions_do_not_reach_a_live_feed() -> None:
    live = BurstSource([_phase("HOSE", Phase.CLOSED, 500)], name="dnse")
    replay = BurstSource(
        [_phase("HOSE", Phase.CONT, 900)], name="replay", authoritative_sessions=False
    )
    bus = SpyBus()
    _run_pair(live, replay, bus)
    assert bus.log == [("sys", 500)]


def test_non_authoritative_source_still_drives_sessions_while_active() -> None:
    replay = BurstSource([_phase("HOSE", Phase.CONT, 1)], authoritative_sessions=False)
    bus = SpyBus()
    _run(replay, bus, timeout_s=0.3)
    assert bus.log == [("sys", 1)]
