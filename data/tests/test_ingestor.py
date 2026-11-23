import asyncio
import contextlib
import datetime
import json
from collections.abc import AsyncIterator, Sequence

import pytest
import redis

from gemtrade_data.contracts._generated import Phase, SessionEvent, Side, Tick
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.sources import DISCONNECTED, SourceItem

pytestmark = pytest.mark.redis

MONDAY_10_VN = datetime.datetime(2026, 11, 23, 3, 0, tzinfo=datetime.UTC)


class FixedClock:
    def now(self) -> datetime.datetime:
        return MONDAY_10_VN

    def trading_date(self) -> datetime.date:
        return datetime.date(2026, 11, 23)


class AlwaysTrading:
    def is_trading_day(self, day: datetime.date) -> bool:
        return True


class ScriptedSource:
    def __init__(self, name: str, items: Sequence[SourceItem], delay_s: float = 0.0) -> None:
        self.name = name
        self._items = items
        self._delay_s = delay_s

    async def stream(self) -> AsyncIterator[SourceItem]:
        await asyncio.sleep(self._delay_s)
        for item in self._items:
            yield item
            await asyncio.sleep(0)
        await asyncio.sleep(3600)


def _tick(src: str, index: int) -> Tick:
    return Tick(v=1, src=src, sym="HOSE:VNM", ts=1_000 + index, px=100 + index, vol=1, side=Side.B)


def _run(
    valkey: redis.Redis, sources: Sequence[ScriptedSource], controller: FailoverController
) -> None:
    async def go() -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(
                run_ingestor(
                    sources,
                    controller,
                    TickBus(valkey),
                    FixedClock(),
                    calendar=AlwaysTrading(),
                    check_interval_s=0.01,
                ),
                timeout=0.6,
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


def test_active_session_events_are_forwarded_standby_ones_are_not(valkey: redis.Redis) -> None:
    pubsub = valkey.pubsub()
    pubsub.subscribe("sys:session")
    pubsub.get_message(timeout=1)

    def session(market: str) -> SessionEvent:
        return SessionEvent(v=1, kind="session", market=market, phase=Phase.CONT, ts=1)

    primary = ScriptedSource("primary", [session("A")])
    standby = ScriptedSource("standby", [session("B")])
    _run(valkey, [primary, standby], FailoverController("primary", "standby"))
    markets = []
    while (message := pubsub.get_message(timeout=0.2)) is not None:
        markets.append(json.loads(message["data"]).get("market"))
    assert markets == ["A"]
