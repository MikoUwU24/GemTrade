import asyncio
import contextlib
import datetime
import json
from collections.abc import AsyncIterator, Callable, Sequence

import pytest
import redis

from gemtrade_data.contracts._generated import Phase, SessionEvent, Side, Tick
from gemtrade_data.marketdata.bus import BusFullError, TickBus
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.session_hours import always_in_session
from gemtrade_data.realtime.sources import DISCONNECTED, SourceItem

pytestmark = pytest.mark.redis

MONDAY_10_VN = datetime.datetime(2026, 11, 23, 3, 0, tzinfo=datetime.UTC)


class FixedClock:
    def __init__(self, start: datetime.datetime = MONDAY_10_VN) -> None:
        self._now = start

    def advance(self, milliseconds: int) -> None:
        self._now += datetime.timedelta(milliseconds=milliseconds)

    def now(self) -> datetime.datetime:
        return self._now

    def trading_date(self) -> datetime.date:
        return self._now.date()


Step = SourceItem | float | Callable[[], None]


class ScriptedSource:
    """Yields items; floats sleep, callables run (e.g. to advance the fake clock)."""

    def __init__(self, name: str, items: Sequence[Step], delay_s: float = 0.0) -> None:
        self.name = name
        self.authoritative_sessions = False
        self._items = items
        self._delay_s = delay_s

    async def stream(self) -> AsyncIterator[SourceItem]:
        await asyncio.sleep(self._delay_s)
        for item in self._items:
            if callable(item):
                item()
            elif isinstance(item, float):
                await asyncio.sleep(item)
            else:
                yield item
            await asyncio.sleep(0)
        await asyncio.sleep(3600)


def _tick(src: str, index: int) -> Tick:
    return Tick(v=1, src=src, sym="HOSE:VNM", ts=1_000 + index, px=100 + index, vol=1, side=Side.B)


def _run(
    valkey: redis.Redis,
    sources: Sequence[ScriptedSource],
    controller: FailoverController,
    clock: FixedClock | None = None,
    timeout_s: float = 0.6,
) -> None:
    async def go() -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(
                run_ingestor(
                    sources,
                    controller,
                    TickBus(valkey),
                    clock or FixedClock(),
                    session=always_in_session,
                    check_interval_s=0.01,
                ),
                timeout=timeout_s,
            )

    asyncio.run(go())


def _stream_srcs(valkey: redis.Redis) -> list[tuple[str, int]]:
    return [(f["src"], int(f["px"])) for _id, f in valkey.xrange("md:ticks")]


def test_only_active_source_is_published(valkey: redis.Redis) -> None:
    primary = ScriptedSource("primary", [_tick("primary", i) for i in range(3)])
    standby = ScriptedSource("standby", [_tick("standby", i + 10) for i in range(3)])
    _run(valkey, [primary, standby], FailoverController("primary", "standby"))
    assert _stream_srcs(valkey) == [("primary", 100), ("primary", 101), ("primary", 102)]


def test_standby_replay_at_failover_boundary_is_deduplicated(valkey: redis.Redis) -> None:
    """Review Focus 3: standby re-emits 3 ticks the primary already published."""
    primary_ticks = [_tick("primary", i) for i in range(5)]
    primary = ScriptedSource("primary", [*primary_ticks, DISCONNECTED])
    replayed = [_tick("standby", i) for i in (2, 3, 4)]
    standby = ScriptedSource("standby", [*replayed, _tick("standby", 5)], delay_s=0.2)
    _run(valkey, [primary, standby], FailoverController("primary", "standby"))
    assert _stream_srcs(valkey) == [
        *[("primary", 100 + i) for i in range(5)],
        ("standby", 105),
    ]


def test_switch_is_announced_on_sys_session_with_from_key(valkey: redis.Redis) -> None:
    pubsub = valkey.pubsub()
    pubsub.subscribe("sys:session")
    pubsub.get_message(timeout=1)
    primary = ScriptedSource("primary", [DISCONNECTED])
    standby = ScriptedSource("standby", [_tick("standby", 1)], delay_s=0.2)
    _run(valkey, [primary, standby], FailoverController("primary", "standby"))
    payloads = []
    while (message := pubsub.get_message(timeout=0.2)) is not None:
        payloads.append(json.loads(message["data"]))
    switches = [p for p in payloads if p["kind"] == "source_switch"]
    assert len(switches) == 1
    assert switches[0]["from"] == "primary"
    assert switches[0]["to"] == "standby"
    assert "from_" not in switches[0]
    assert switches[0]["ts"] == int(MONDAY_10_VN.timestamp() * 1000)


def test_session_events_from_an_authoritative_standby_are_forwarded(
    valkey: redis.Redis,
) -> None:
    """Phases are market facts: a live standby's seed must reach the processor too."""
    pubsub = valkey.pubsub()
    pubsub.subscribe("sys:session")
    pubsub.get_message(timeout=1)

    def session(market: str) -> SessionEvent:
        return SessionEvent(v=1, kind="session", market=market, phase=Phase.CONT, ts=1)

    primary = ScriptedSource("primary", [session("A")])
    standby = ScriptedSource("standby", [session("B")])
    standby.authoritative_sessions = True
    _run(valkey, [primary, standby], FailoverController("primary", "standby"))
    markets = []
    while (message := pubsub.get_message(timeout=0.2)) is not None:
        markets.append(json.loads(message["data"]).get("market"))
    assert sorted(markets) == ["A", "B"]


def test_same_source_identical_trades_are_both_published(valkey: redis.Redis) -> None:
    same = _tick("primary", 1)
    primary = ScriptedSource("primary", [same, same])
    _run(valkey, [primary], FailoverController("primary", None))
    assert _stream_srcs(valkey) == [("primary", 101), ("primary", 101)]


@pytest.mark.parametrize(
    "start",
    [
        datetime.datetime(2026, 11, 28, 13, 0, tzinfo=datetime.UTC),  # Saturday 20:00 VN
        MONDAY_10_VN,
    ],
)
def test_silent_primary_hands_over_after_30s_and_standby_ticks_before_are_held_back(
    valkey: redis.Redis, start: datetime.datetime
) -> None:
    clock = FixedClock(start)
    pause = 0.05

    def advance() -> None:
        clock.advance(10_000)

    primary = ScriptedSource("primary", [_tick("primary", 0)])
    standby = ScriptedSource(
        "standby",
        [
            _tick("standby", 100),
            pause, advance, pause, _tick("standby", 101),
            pause, advance, pause, _tick("standby", 102),
            pause, advance, pause, _tick("standby", 103),
        ],
    )  # fmt: skip
    pubsub = valkey.pubsub()
    pubsub.subscribe("sys:session")
    pubsub.get_message(timeout=1)
    _run(valkey, [primary, standby], FailoverController("primary", "standby"), clock, 1.5)
    assert _stream_srcs(valkey) == [("primary", 100), ("standby", 203)]
    kinds = []
    while (message := pubsub.get_message(timeout=0.2)) is not None:
        kinds.append(json.loads(message["data"])["kind"])
    assert kinds == ["source_switch"]


class _FullBus(TickBus):
    def publish_ticks(self, ticks: Sequence[Tick], seq_marks: object = None) -> list[str]:
        raise BusFullError("full")


def test_bus_error_stops_every_source(valkey: redis.Redis) -> None:
    cancelled: list[str] = []

    class Tracked(ScriptedSource):
        async def stream(self) -> AsyncIterator[SourceItem]:
            try:
                async for item in super().stream():
                    yield item
            except asyncio.CancelledError:
                cancelled.append(self.name)
                raise

    sources = [Tracked("primary", [_tick("primary", 1)]), Tracked("standby", [])]

    async def go() -> None:
        await asyncio.wait_for(
            run_ingestor(
                sources,
                FailoverController("primary", "standby"),
                _FullBus(valkey),
                FixedClock(),
                session=always_in_session,
                check_interval_s=0.01,
            ),
            timeout=2,
        )

    with pytest.raises(BusFullError):
        asyncio.run(go())
    # Publishing happens in the batch flusher, so no source survives a bus failure.
    assert sorted(cancelled) == ["primary", "standby"]
