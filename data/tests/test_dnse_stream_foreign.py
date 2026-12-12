import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path
from unittest.mock import Mock

import pytest
import redis

from gemtrade_data.contracts import ForeignFlow
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.realtime.dnse_messages import (
    SESSION_MARKETS,
    DnseFeedState,
    dnse_message_to_events,
)
from gemtrade_data.realtime.dnse_stream import (
    DnseCredentials,
    DnseStreamOptions,
    DnseStreamSource,
    Shard,
    plan_shards,
)
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.foreign_store import ForeignStore
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.session_hours import always_in_session
from gemtrade_data.realtime.sources import SourceItem

FIXTURE = Path(__file__).parent / "fixtures" / "dnse" / "foreign_trading_fpt.json"
ROW = json.loads(FIXTURE.read_text(encoding="utf-8"))["foreigners"][0]
INSTRUMENTS = {sym: InstrumentMeta(sym, "stock", "HOSE", 0) for sym in ("FPT", "VNM")}


def test_plan_counts_foreign_pairs_and_subscribes_once() -> None:
    shards = plan_shards(
        ["FPT", "VNM"],
        INSTRUMENTS,
        max_pairs=200,
        max_connections=10,
        foreign_symbols=["FPT", "FPT"],
    )
    assert sum(shard.pairs for shard in shards) == len(SESSION_MARKETS) + 3
    assert shards[0].foreign_symbols == ("FPT",)
    expected = {"name": "foreign.G1.msgpack", "symbols": ["FPT"]}
    assert expected in shards[0].subscribe_message("msgpack")["channels"]
    assert expected not in shards[0].subscribe_message("msgpack", {"FPT"})["channels"]


def test_plan_still_refuses_over_capacity() -> None:
    symbols = [f"S{index:04d}" for index in range(1_000)]
    instruments = {sym: InstrumentMeta(sym, "stock", "HOSE", 0) for sym in symbols}
    with pytest.raises(ValueError, match="connections"):
        plan_shards(
            symbols, instruments, max_pairs=200, max_connections=10, foreign_symbols=symbols
        )
    at_limit = plan_shards(
        symbols, instruments, max_pairs=200, max_connections=10, foreign_symbols=symbols[:996]
    )
    assert len(at_limit) == 10
    assert all(shard.pairs == 200 for shard in at_limit)


def test_foreign_only_socket_ping_cannot_mark_ticks_as_reconnected() -> None:
    source = DnseStreamSource(
        DnseCredentials("key", "test"),
        ["FPT"],
        instruments=INSTRUMENTS,
        history=Mock(),
        clock=ReplayClock(),
        options=DnseStreamOptions(foreign_symbols=("FPT",)),
    )
    bridge = Mock()
    shard = Shard(trade_symbols=(), channels=(), foreign_symbols=("FPT",))
    asyncio.run(source._handle_frame(Mock(), '{"action":"pong"}', bridge, shard))
    bridge.offer.assert_not_called()


def test_dynamic_trade_changes_preserve_foreign_subscriptions() -> None:
    source = DnseStreamSource(
        DnseCredentials("key", "test"),
        ["FPT"],
        instruments=INSTRUMENTS,
        history=Mock(),
        clock=ReplayClock(),
        options=DnseStreamOptions(foreign_symbols=("FPT",)),
    )
    source.subscribe(["VNM"])
    assert source.shards[0].foreign_symbols == ("FPT",)
    source.unsubscribe(["VNM"])
    assert source.shards[0].foreign_symbols == ("FPT",)


@pytest.mark.parametrize(
    "envelope",
    [{"channel": "foreign.G1.msgpack"}, {"foreignInvestorTypeCode": "test", "T": "unverified"}],
)
def test_foreign_message_becomes_flow_and_never_a_trade(envelope: dict[str, str]) -> None:
    raw = {**envelope, **ROW}
    items = dnse_message_to_events(raw, INSTRUMENTS, src="dnse")
    assert len(items) == 1 and isinstance(items[0], ForeignFlow)
    assert items[0].netValue == 108_930_034_550
    state = DnseFeedState(INSTRUMENTS)
    assert state.accept_message(raw, received_ms=0) == items
    assert state.last_trade_ms("FPT") is None
    assert state.accept_message({**raw, "symbol": "UNKNOWN"}, received_ms=0) == []
    assert state.accept_message({**raw, "totalSellVolume": "NaN"}, received_ms=0) == []


@pytest.mark.redis
def test_ingestor_writes_foreign_without_publishing_or_signalling_liveness(
    valkey: redis.Redis,
) -> None:
    class SnapshotSource:
        name = "dnse"

        async def stream(self) -> AsyncIterator[SourceItem]:
            for item in dnse_message_to_events(
                {"channel": "foreign.G1.msgpack", **ROW}, INSTRUMENTS
            ):
                yield item

    controller = Mock(wraps=FailoverController("dnse", None))
    controller.active = "dnse"
    store = ForeignStore(valkey)
    asyncio.run(
        run_ingestor(
            [SnapshotSource()],
            controller,
            TickBus(valkey),
            ReplayClock(),
            session=always_in_session,
            foreign_store=store,
        )
    )
    assert store.read_many(["FPT"])["FPT"].buyVolume == 3_796_812
    controller.on_message.assert_not_called()
    assert valkey.xlen("md:ticks") == 0
