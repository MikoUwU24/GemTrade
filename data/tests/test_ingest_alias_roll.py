import asyncio
import contextlib
import datetime
import logging
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from contextlib import asynccontextmanager
from typing import Any

import msgpack
import pytest

from gemtrade_data.cli import resolve_standby_symbols
from gemtrade_data.contracts._generated import (
    ClockEvent,
    SessionEvent,
    SourceSwitchEvent,
    Tick,
)
from gemtrade_data.realtime.alias_resolver import AliasChange, AliasResolver
from gemtrade_data.realtime.dnse_stream import (
    DnseCredentials,
    DnseStreamOptions,
    DnseStreamSource,
)
from gemtrade_data.realtime.dnse_trades import TradeRow
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.rest_poll import RestPollSource
from gemtrade_data.realtime.seq_marks import SeqMarks
from gemtrade_data.realtime.session_hours import always_in_session
from gemtrade_data.realtime.sources import SourceItem

DAY_1 = datetime.datetime(2026, 12, 17, 3, 0, tzinfo=datetime.UTC)  # 2026-12-17 10:00 VN
DAY_2 = datetime.datetime(2026, 12, 18, 3, 0, tzinfo=datetime.UTC)  # 2026-12-18 10:00 VN

INSTRUMENTS = {
    "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
    "S7OLD": InstrumentMeta("S7OLD", "future", "HNX", 1),
    "S7NEW": InstrumentMeta("S7NEW", "future", "HNX", 1),
    "VNINDEX": InstrumentMeta("VNINDEX", "index", "INDEX", 2),
}


class MutableClock:
    def __init__(self, start: datetime.datetime = DAY_1) -> None:
        self._now = start

    def set(self, moment: datetime.datetime) -> None:
        self._now = moment

    def now(self) -> datetime.datetime:
        return self._now

    def trading_date(self) -> datetime.date:
        return self._now.date()


class NullBus:
    def publish_ticks(self, ticks: Sequence[Tick], seq_marks: SeqMarks | None = None) -> list[str]:
        return [str(index) for index in range(len(ticks))]

    def publish_sys(self, message: SessionEvent | ClockEvent | SourceSwitchEvent) -> int:
        return 1

    def set_active_source(self, name: str, ts: int) -> None:
        pass


class FakeSubscribableSource:
    def __init__(
        self,
        name: str,
        initial: Sequence[str],
        steps: Sequence[float | Callable[[], None]] = (),
    ) -> None:
        self.name = name
        self.subscribed: list[list[str]] = []
        self.unsubscribed: list[list[str]] = []
        self.current: list[str] = list(initial)
        self._steps = steps

    def subscribe(self, symbols: Sequence[str]) -> None:
        batch = list(symbols)
        self.subscribed.append(batch)
        for symbol in batch:
            if symbol not in self.current:
                self.current.append(symbol)

    def unsubscribe(self, symbols: Sequence[str]) -> None:
        batch = list(symbols)
        self.unsubscribed.append(batch)
        self.current = [symbol for symbol in self.current if symbol not in batch]

    async def stream(self) -> AsyncIterator[SourceItem]:
        for step in self._steps:
            if callable(step):
                step()
            else:
                await asyncio.sleep(step)
            await asyncio.sleep(0)
        await asyncio.sleep(3600)
        if False:  # pragma: no cover - makes this an async generator
            yield  # type: ignore[misc]


def _run_with_resolver(
    sources: Sequence[FakeSubscribableSource],
    clock: MutableClock,
    resolver: AliasResolver,
    *,
    timeout_s: float = 0.25,
) -> None:
    async def go() -> None:
        standby = sources[1].name if len(sources) > 1 else None
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(
                run_ingestor(
                    sources,
                    FailoverController(sources[0].name, standby),
                    NullBus(),
                    clock,
                    session=always_in_session,
                    check_interval_s=0.01,
                    alias_resolver=resolver,
                ),
                timeout=timeout_s,
            )

    asyncio.run(go())


def test_roll_on_new_trading_date_swaps_subscription(caplog: pytest.LogCaptureFixture) -> None:
    """D: VN30F1M->S7OLD; D+1: ->S7NEW => unsubscribe S7OLD, subscribe S7NEW on both sources."""
    seen_dates: list[datetime.date] = []

    def load(trading_date: datetime.date) -> Mapping[str, str]:
        seen_dates.append(trading_date)
        return {"VN30F1M": "S7NEW" if trading_date >= DAY_2.date() else "S7OLD"}

    resolver = AliasResolver(load)
    initial = resolver.resolve(["FPT", "VN30F1M"], DAY_1.date())
    assert initial == ["FPT", "S7OLD"]

    clock = MutableClock(DAY_1)

    def advance_day() -> None:
        clock.set(DAY_2)

    primary = FakeSubscribableSource("dnse", initial, steps=[0.04, advance_day])
    standby = FakeSubscribableSource("rest_poll", initial)

    with caplog.at_level(logging.INFO):
        _run_with_resolver([primary, standby], clock, resolver)

    assert seen_dates == [DAY_1.date(), DAY_1.date(), DAY_2.date()]

    for source in (primary, standby):
        assert source.unsubscribed == [["S7OLD"]]
        assert source.subscribed == [["S7NEW"]]
        assert source.current == ["FPT", "S7NEW"]

    roll_logs = [
        record.getMessage()
        for record in caplog.records
        if record.levelno == logging.INFO and "alias roll" in record.getMessage()
    ]
    assert roll_logs == ["alias roll VN30F1M: S7OLD -> S7NEW"]


def test_same_mapping_on_new_date_changes_nothing(caplog: pytest.LogCaptureFixture) -> None:
    mapping: dict[str, str] = {"VN30F1M": "S7OLD"}
    resolver = AliasResolver(lambda _day: dict(mapping))
    initial = resolver.resolve(["FPT", "VN30F1M"], DAY_1.date())

    clock = MutableClock(DAY_1)
    primary = FakeSubscribableSource("dnse", initial, steps=[0.04, lambda: clock.set(DAY_2)])
    standby = FakeSubscribableSource("rest_poll", initial)

    with caplog.at_level(logging.INFO):
        _run_with_resolver([primary, standby], clock, resolver)

    for source in (primary, standby):
        assert source.unsubscribed == []
        assert source.subscribed == []
        assert source.current == ["FPT", "S7OLD"]

    assert not any("alias roll" in record.getMessage() for record in caplog.records)


def test_refresh_failure_keeps_current_subscription_and_logs_warning(
    caplog: pytest.LogCaptureFixture,
) -> None:
    should_fail = False

    def load(_day: datetime.date) -> Mapping[str, str]:
        if should_fail:
            raise RuntimeError("continuous_futures unavailable")
        return {"VN30F1M": "S7OLD"}

    resolver = AliasResolver(load)
    initial = resolver.resolve(["FPT", "VN30F1M"], DAY_1.date())

    clock = MutableClock(DAY_1)

    def advance_and_break() -> None:
        nonlocal should_fail
        should_fail = True
        clock.set(DAY_2)

    primary = FakeSubscribableSource("dnse", initial, steps=[0.04, advance_and_break])
    standby = FakeSubscribableSource("rest_poll", initial)

    with caplog.at_level(logging.WARNING):
        _run_with_resolver([primary, standby], clock, resolver)

    for source in (primary, standby):
        assert source.unsubscribed == []
        assert source.subscribed == []
        assert source.current == ["FPT", "S7OLD"]

    warnings = [record for record in caplog.records if record.levelno == logging.WARNING]
    assert any("alias" in record.getMessage().lower() for record in warnings)


def test_explicitly_requested_real_contract_is_never_unsubscribed_by_roll(
    caplog: pytest.LogCaptureFixture,
) -> None:
    mapping: dict[str, str] = {"VN30F1M": "S7OLD"}
    resolver = AliasResolver(lambda _day: dict(mapping))
    initial = resolver.resolve(["S7OLD", "VN30F1M"], DAY_1.date())
    assert initial == ["S7OLD"]

    clock = MutableClock(DAY_1)

    def advance_day() -> None:
        mapping["VN30F1M"] = "S7NEW"
        clock.set(DAY_2)

    primary = FakeSubscribableSource("dnse", initial, steps=[0.04, advance_day])
    standby = FakeSubscribableSource("rest_poll", initial)

    with caplog.at_level(logging.INFO):
        _run_with_resolver([primary, standby], clock, resolver)

    for source in (primary, standby):
        assert source.unsubscribed == []
        assert source.subscribed == [["S7NEW"]]
        assert source.current == ["S7OLD", "S7NEW"]

    roll_logs = [
        record.getMessage()
        for record in caplog.records
        if record.levelno == logging.INFO and "alias roll" in record.getMessage()
    ]
    assert roll_logs == ["alias roll VN30F1M: S7OLD -> S7NEW"]


def test_alias_resolver_direct_refresh_returns_change_or_none() -> None:
    seen_dates: list[datetime.date] = []

    def load(trading_date: datetime.date) -> Mapping[str, str]:
        seen_dates.append(trading_date)
        return {"VN30F1M": "S7NEW" if trading_date >= DAY_2.date() else "S7OLD"}

    resolver = AliasResolver(load)
    assert resolver.resolve(["FPT", "VN30F1M"], DAY_1.date()) == ["FPT", "S7OLD"]
    assert resolver.refresh(DAY_1.date()) is None

    assert resolver.refresh(DAY_2.date()) == AliasChange(added=["S7NEW"], removed=["S7OLD"])
    assert resolver.refresh(DAY_2.date()) is None
    assert seen_dates == [DAY_1.date(), DAY_1.date(), DAY_2.date(), DAY_2.date()]


def test_rest_poll_source_swaps_polled_symbols_on_roll() -> None:
    polled: list[str] = []

    class RecordingHistory:
        def trades(self, symbol: str, since_ms: int, until_ms: int) -> list[TradeRow]:
            polled.append(symbol)
            return []

    clock = MutableClock(DAY_1)
    swapped = False

    async def fast_sleep(_seconds: float) -> None:
        nonlocal swapped
        await asyncio.sleep(0)
        if not swapped and "S7OLD" in polled:
            swapped = True
            source.unsubscribe(["S7OLD"])
            source.subscribe(["S7NEW"])

    source = RestPollSource(
        RecordingHistory(),
        ["FPT", "S7OLD"],
        instruments=INSTRUMENTS,
        clock=clock,
        session=lambda _now: True,
        sleep=fast_sleep,
    )

    async def run() -> None:
        stream = source.stream()
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(0.2):
                async for _ in stream:
                    pass
        await stream.aclose()

    asyncio.run(run())
    assert "S7OLD" in polled
    assert "S7NEW" in polled
    first_new = polled.index("S7NEW")
    assert "S7OLD" not in polled[first_new:]


def test_dnse_stream_source_sends_unsubscribe_and_subscribe_frames() -> None:
    class FakeSocket:
        def __init__(self) -> None:
            self.inbound: asyncio.Queue[object] = asyncio.Queue()
            self.sent: list[dict[str, Any]] = []
            self.subscribed_event = asyncio.Event()
            self.inbound.put_nowait(
                msgpack.packb({"action": "welcome", "session_id": "c1", "timestamp": 1})
            )

        async def send(self, data: bytes) -> None:
            message = msgpack.unpackb(data)
            self.sent.append(message)
            action = message.get("action")
            if action == "auth":
                self.inbound.put_nowait(msgpack.packb({"action": "auth_success", "user_id": "x"}))
            elif action == "subscribe":
                self.subscribed_event.set()
            elif action == "ping":
                self.inbound.put_nowait(msgpack.packb({"action": "pong", "timestamp": 1}))

        async def recv(self) -> object:
            return await self.inbound.get()

    socket = FakeSocket()

    @asynccontextmanager
    async def connect(_url: str) -> AsyncIterator[FakeSocket]:
        yield socket

    class EmptyHistory:
        def trades(self, symbol: str, since_ms: int, until_ms: int) -> list[TradeRow]:
            return []

    source = DnseStreamSource(
        DnseCredentials("k", "s"),
        ["FPT", "S7OLD"],
        instruments=INSTRUMENTS,
        history=EmptyHistory(),
        clock=MutableClock(DAY_1),
        connect=connect,
        options=DnseStreamOptions(ping_interval_s=5.0, liveness_timeout_s=10.0),
    )

    async def run() -> None:
        stream = source.stream()
        pump = asyncio.create_task(anext(stream))
        await asyncio.wait_for(socket.subscribed_event.wait(), timeout=1.0)
        source.unsubscribe(["S7OLD"])
        source.subscribe(["S7NEW"])
        for _ in range(50):
            actions = [msg["action"] for msg in socket.sent]
            if actions.count("unsubscribe") >= 1 and actions.count("subscribe") >= 2:
                break
            await asyncio.sleep(0.01)
        pump.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await pump
        await stream.aclose()

    asyncio.run(run())
    unsub = [msg for msg in socket.sent if msg["action"] == "unsubscribe"]
    subs = [msg for msg in socket.sent if msg["action"] == "subscribe"]
    assert len(unsub) == 1
    assert unsub[0]["channels"] == [{"name": "tick_extra.G1.msgpack", "symbols": ["S7OLD"]}]
    assert len(subs) == 2
    assert subs[1]["channels"] == [{"name": "tick_extra.G1.msgpack", "symbols": ["S7NEW"]}]
    assert [sym for shard in source.shards for sym in shard.trade_symbols] == ["FPT", "S7NEW"]


def test_rollover_subscribes_both_sources() -> None:
    """With a standby subset, futures rollover still unsubscribes old and subscribes new on both."""

    def load(trading_date: datetime.date) -> Mapping[str, str]:
        return {"VN30F1M": "S7NEW" if trading_date >= DAY_2.date() else "S7OLD"}

    resolver = AliasResolver(load)
    primary_initial = resolver.resolve(["FPT", "CEO", "VN30F1M"], DAY_1.date())
    standby_initial = resolve_standby_symbols(["FPT", "VN30F1M"], primary_initial, resolver.aliases)
    assert primary_initial == ["FPT", "CEO", "S7OLD"]
    assert standby_initial == ["FPT", "S7OLD"]

    clock = MutableClock(DAY_1)
    primary = FakeSubscribableSource(
        "dnse", primary_initial, steps=[0.04, lambda: clock.set(DAY_2)]
    )
    standby = FakeSubscribableSource("rest_poll", standby_initial)

    _run_with_resolver([primary, standby], clock, resolver)

    assert primary.unsubscribed == [["S7OLD"]]
    assert primary.subscribed == [["S7NEW"]]
    assert primary.current == ["FPT", "CEO", "S7NEW"]

    assert standby.unsubscribed == [["S7OLD"]]
    assert standby.subscribed == [["S7NEW"]]
    assert standby.current == ["FPT", "S7NEW"]
