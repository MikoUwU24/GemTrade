"""Scale tests for DNSE stream sharding, reconnect backfill, and budget resilience."""

import asyncio
import datetime
import logging
import threading
from collections import Counter
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, nullcontext
from typing import Any, cast

import msgpack
import pytest

from gemtrade_data.adapters.dnse_client import DnseClient
from gemtrade_data.contracts._generated import Tick
from gemtrade_data.realtime.dnse_budget import RequestBudget
from gemtrade_data.realtime.dnse_stream import (
    MAX_CONNECTIONS,
    MAX_PAIRS_PER_CONNECTION,
    DnseCredentials,
    DnseStreamOptions,
    DnseStreamSource,
    plan_shards,
)
from gemtrade_data.realtime.dnse_trades import DnseTradeHistory, TradeHistory, TradeRow
from gemtrade_data.realtime.reference_prices import InstrumentMeta

INDEX_SYMBOLS = ("VNINDEX", "VN30", "HNXINDEX", "UPCOMINDEX")
FUTURE_SYMBOLS = ("41I1F1000", "41I1F2000", "41I1G1000", "41I1G2000")
HOSE_COUNT = 434
HNX_COUNT = 299
UPCOM_COUNT = 808
FULL_MARKET_SYMBOL_COUNT = 1_549
TRADE_SYMBOL_COUNT = 1_545
SESSION_CHANNEL_COUNT = 4
EXPECTED_SHARD_COUNT = 8
BUDGET_ALLOWANCE = 50

NOW = datetime.datetime(2030, 6, 10, 3, 0, tzinfo=datetime.UTC)
MARK_TIME_VN = "2030-06-10 09:15:01.500"
MARK_MS = int(
    datetime.datetime(2030, 6, 10, 2, 15, 1, 500_000, tzinfo=datetime.UTC).timestamp() * 1000
)
POST_RECONNECT_TIME_VN = "2030-06-10 09:20:00.000"
INITIAL_SEQ = 10
POST_RECONNECT_SEQ = 20

CREDENTIALS = DnseCredentials(api_key="scale-test-key", api_secret="scale-test-secret")
SCALE_OPTIONS = DnseStreamOptions(
    ping_interval_s=30.0,
    liveness_timeout_s=60.0,
    handshake_timeout_s=5.0,
    max_connection_age_s=3600.0,
    queue_limit=4_096,
)


class FixedClock:
    def now(self) -> datetime.datetime:
        return NOW

    def trading_date(self) -> datetime.date:
        return NOW.date()


def _build_full_market() -> tuple[list[str], dict[str, InstrumentMeta]]:
    """Build synthetic full-market universe matching priority order:
    4 indices -> 4 VN30 futures (41I1%) -> 434 HOSE -> 299 HNX -> 808 UPCoM = 1,549 symbols.
    """
    hose = [f"HO{idx:03d}" for idx in range(HOSE_COUNT)]
    hnx = [f"HN{idx:03d}" for idx in range(HNX_COUNT)]
    upcom = [f"UP{idx:03d}" for idx in range(UPCOM_COUNT)]
    symbols = [*INDEX_SYMBOLS, *FUTURE_SYMBOLS, *hose, *hnx, *upcom]
    instruments: dict[str, InstrumentMeta] = {
        **{sym: InstrumentMeta(sym, "index", "INDEX", 2) for sym in INDEX_SYMBOLS},
        **{sym: InstrumentMeta(sym, "future", "HNX", 1) for sym in FUTURE_SYMBOLS},
        **{sym: InstrumentMeta(sym, "stock", "HOSE", 0) for sym in hose},
        **{sym: InstrumentMeta(sym, "stock", "HNX", 0) for sym in hnx},
        **{sym: InstrumentMeta(sym, "stock", "UPCOM", 0) for sym in upcom},
    }
    return symbols, instruments


def _trade_frame(symbol: str, *, seq: int, time_vn: str) -> dict[str, object]:
    price = 1_300.0 if symbol.startswith("41I1") else 44.9
    return {
        "T": "te",
        "symbol": symbol,
        "matchPrice": price,
        "matchQtty": 10,
        "side": "BUY",
        "totalVolumeTraded": seq,
        "time": time_vn,
    }


def _subscribed_trade_symbols(message: dict[str, Any]) -> list[str]:
    for channel in message.get("channels", ()):
        if isinstance(channel, dict) and str(channel.get("name", "")).startswith("tick_extra"):
            return [str(sym) for sym in channel.get("symbols", ())]
    return []


class ReconnectScaleSocket:
    """Fake DNSE socket that scripts each shard by its subscribed symbols, independent of
    concurrent connection ordering across shards."""

    def __init__(self, on_subscribe: Callable[[list[str], "ReconnectScaleSocket"], None]) -> None:
        self.inbound: asyncio.Queue[object] = asyncio.Queue()
        self._on_subscribe = on_subscribe
        self.push({"action": "welcome", "session_id": "scale_conn", "timestamp": 1})

    def push(self, item: object) -> None:
        self.inbound.put_nowait(msgpack.packb(item) if isinstance(item, dict) else item)

    async def send(self, data: bytes) -> None:
        message = msgpack.unpackb(data)
        action = message.get("action")
        if action == "auth":
            self.push({"action": "auth_success", "user_id": "<REDACTED>"})
        elif action == "subscribe":
            self._on_subscribe(_subscribed_trade_symbols(message), self)
        elif action == "ping":
            self.push({"action": "pong", "timestamp": 1})

    async def recv(self) -> object:
        item = await self.inbound.get()
        if isinstance(item, Exception):
            raise item
        return item


class ReconnectScaleConnector:
    """Issues a fresh `ReconnectScaleSocket` per connection; disconnects each shard once."""

    def __init__(self) -> None:
        self._attempts: dict[str, int] = {}

    def _handle_subscribe(self, trade_symbols: list[str], socket: ReconnectScaleSocket) -> None:
        shard_key = trade_symbols[0]
        attempt = self._attempts.get(shard_key, 0) + 1
        self._attempts[shard_key] = attempt
        if attempt == 1:
            for sym in trade_symbols:
                socket.push(_trade_frame(sym, seq=INITIAL_SEQ, time_vn=MARK_TIME_VN))
            socket.push(OSError("simulated full-market disconnect"))
            return
        socket.push(
            _trade_frame(trade_symbols[0], seq=POST_RECONNECT_SEQ, time_vn=POST_RECONNECT_TIME_VN)
        )

    def __call__(self, _url: str) -> Any:
        @asynccontextmanager
        async def connection() -> AsyncIterator[ReconnectScaleSocket]:
            yield ReconnectScaleSocket(self._handle_subscribe)

        return connection()


class RecordingTradeHistory:
    """Thread-safe `TradeHistory` double recording every `(symbol, since_ms, until_ms)` call."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.calls: list[tuple[str, int, int]] = []

    def trades(self, symbol: str, since_ms: int, until_ms: int) -> list[TradeRow]:
        with self._lock:
            self.calls.append((symbol, since_ms, until_ms))
        return []


class StubDnseClient:
    """No-network stub for `DnseClient.get` used with real `DnseTradeHistory` + `RequestBudget`."""

    def get(self, _path: str, _params: dict[str, str | int]) -> dict[str, object]:
        return {"trades": []}


async def _no_sleep(_seconds: float) -> None:
    return None


def _collect_post_reconnect_ticks(
    source: DnseStreamSource,
    expected_shards: int,
    timeout_s: float = 10.0,
) -> list[Tick]:
    """Drain the stream until every shard emits its post-reconnect tick (seq == 20)."""
    post_reconnect: list[Tick] = []

    async def run() -> None:
        stream = source.stream()
        try:
            async with asyncio.timeout(timeout_s):
                async for item in stream:
                    if isinstance(item, Tick) and item.seq == POST_RECONNECT_SEQ:
                        post_reconnect.append(item)
                        if len(post_reconnect) == expected_shards:
                            return
        finally:
            await stream.aclose()

    asyncio.run(run())
    return post_reconnect


def _run_full_market_reconnect(history: TradeHistory) -> tuple[DnseStreamSource, list[Tick]]:
    symbols, instruments = _build_full_market()
    source = DnseStreamSource(
        CREDENTIALS,
        symbols,
        instruments=instruments,
        history=history,
        clock=FixedClock(),
        connect=ReconnectScaleConnector(),
        options=SCALE_OPTIONS,
        sleep=_no_sleep,
    )
    post_reconnect = _collect_post_reconnect_ticks(source, expected_shards=len(source.shards))
    return source, post_reconnect


def test_universe_cli_with_full_market_foreign_pairs(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from gemtrade_data.cli import main

    symbols, instruments = _build_full_market()
    monkeypatch.setenv("DATABASE_URL", "postgres://unused")
    monkeypatch.setattr("gemtrade_data.cli.connect", lambda _: nullcontext(object()))
    monkeypatch.setattr("gemtrade_data.cli.load_universe", lambda *_: symbols)
    monkeypatch.setattr("gemtrade_data.cli.load_instruments", lambda _: instruments)
    assert main(["universe", "--exchanges", "HOSE,HNX,UPCOM"]) == 0
    result = capsys.readouterr()
    assert result.err == "1549 symbols, 10 connections\n"
    assert result.out.strip().split(",")[2:] == symbols


def test_full_market_with_hose_foreign_fits_ten_connections() -> None:
    symbols, instruments = _build_full_market()
    foreign = [sym for sym in symbols if instruments[sym].exchange == "HOSE"]
    shards = plan_shards(
        symbols, instruments, max_pairs=200, max_connections=10, foreign_symbols=foreign
    )
    assert len(shards) == 10
    assert sum(shard.pairs for shard in shards) == 1_987
    assert all(shard.pairs <= 200 for shard in shards)
    assert [sym for shard in shards for sym in shard.foreign_symbols] == foreign


def test_full_market_shards_pack_into_eight_connections_with_sessions_and_hose_first() -> None:
    symbols, instruments = _build_full_market()
    assert len(symbols) == FULL_MARKET_SYMBOL_COUNT

    shards = plan_shards(
        symbols,
        instruments,
        max_pairs=MAX_PAIRS_PER_CONNECTION,
        max_connections=MAX_CONNECTIONS,
    )

    assert len(shards) == EXPECTED_SHARD_COUNT
    assert all(shard.pairs <= MAX_PAIRS_PER_CONNECTION for shard in shards)
    assert [shard.pairs for shard in shards] == [200, 200, 200, 200, 200, 200, 200, 153]
    assert sum(shard.pairs for shard in shards) == FULL_MARKET_SYMBOL_COUNT + SESSION_CHANNEL_COUNT

    first_shard = shards[0]
    assert sum(ch.startswith("session.") for ch in first_shard.channels) == SESSION_CHANNEL_COUNT
    assert sum(ch.startswith("market_index.") for ch in first_shard.channels) == len(INDEX_SYMBOLS)
    first_exchanges = {instruments[sym].exchange for sym in first_shard.trade_symbols}
    assert "HOSE" in first_exchanges
    assert "UPCOM" not in first_exchanges
    assert all(
        instruments[sym].kind == "future" or instruments[sym].exchange == "HOSE"
        for sym in first_shard.trade_symbols
    )

    ordered_trade_symbols = [sym for shard in shards for sym in shard.trade_symbols]
    assert len(ordered_trade_symbols) == TRADE_SYMBOL_COUNT
    last_hose_pos = max(
        idx for idx, sym in enumerate(ordered_trade_symbols) if instruments[sym].exchange == "HOSE"
    )
    first_hnx_stock_pos = min(
        idx
        for idx, sym in enumerate(ordered_trade_symbols)
        if instruments[sym].kind == "stock" and instruments[sym].exchange == "HNX"
    )
    first_upcom_pos = min(
        idx for idx, sym in enumerate(ordered_trade_symbols) if instruments[sym].exchange == "UPCOM"
    )
    assert last_hose_pos < first_hnx_stock_pos < first_upcom_pos


def test_full_market_reconnect_backfills_each_marked_trade_symbol_once_and_skips_indices() -> None:
    history = RecordingTradeHistory()
    source, post_reconnect = _run_full_market_reconnect(history)

    assert len(source.shards) == EXPECTED_SHARD_COUNT
    assert len(post_reconnect) == EXPECTED_SHARD_COUNT

    expected_trade_symbols = {sym for shard in source.shards for sym in shard.trade_symbols}
    assert len(expected_trade_symbols) == TRADE_SYMBOL_COUNT

    counts = Counter(sym for sym, _since, _until in history.calls)
    assert set(counts) == expected_trade_symbols
    assert all(count == 1 for count in counts.values())
    assert all(index_sym not in counts for index_sym in INDEX_SYMBOLS)
    assert all(since_ms == MARK_MS for _sym, since_ms, _until in history.calls)


def test_budget_denial_mid_backfill_logs_gap_stays_open_and_stream_keeps_pumping_ticks(
    caplog: pytest.LogCaptureFixture,
) -> None:
    budget = RequestBudget(
        "trades",
        hourly_limit=BUDGET_ALLOWANCE,
        daily_limit=BUDGET_ALLOWANCE,
        clock=FixedClock(),
    )
    history = DnseTradeHistory(
        cast(DnseClient, StubDnseClient()),
        budget=budget,
        share=1.0,
    )

    with caplog.at_level(logging.WARNING, logger="gemtrade_data.realtime.dnse_stream"):
        source, post_reconnect = _run_full_market_reconnect(history)

    assert history.requests == BUDGET_ALLOWANCE
    gap_logs = [
        record.getMessage() for record in caplog.records if "gap stays open" in record.getMessage()
    ]
    assert len(gap_logs) == TRADE_SYMBOL_COUNT - BUDGET_ALLOWANCE
    assert len(post_reconnect) == len(source.shards) == EXPECTED_SHARD_COUNT
