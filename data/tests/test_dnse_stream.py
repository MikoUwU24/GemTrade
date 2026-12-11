import asyncio
import contextlib
import datetime
import hashlib
import hmac
import json
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import msgpack
import pytest

from gemtrade_data.adapters.base import SourceSymbolError, SourceUnavailable
from gemtrade_data.contracts._generated import Phase, SessionEvent, Tick
from gemtrade_data.realtime.dnse_stream import (
    BackfillResume,
    DnseCredentials,
    DnseStreamAuthError,
    DnseStreamOptions,
    DnseStreamSource,
    auth_message,
    plan_shards,
)
from gemtrade_data.realtime.dnse_trades import TradeRow
from gemtrade_data.realtime.reference_prices import InstrumentMeta
from gemtrade_data.realtime.sources import DISCONNECTED, HEARTBEAT, SourceItem

FIXTURES = Path(__file__).parent / "fixtures" / "dnse_stream"
STREAM: dict[str, Any] = json.loads((FIXTURES / "stream_messages.json").read_text(encoding="utf-8"))
REST_TRADES: list[dict[str, Any]] = json.loads(
    (FIXTURES / "rest_trades.json").read_text(encoding="utf-8")
)
FPT_ROWS = [row for row in REST_TRADES if row["symbol"] == "FPT"][:3]  # seq 20, 50, 70
NOW = datetime.datetime(2026, 11, 23, 3, 0, tzinfo=datetime.UTC)
CREDENTIALS = DnseCredentials(api_key="test-key", api_secret="test-secret")

INSTRUMENTS = {
    "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
    "HPG": InstrumentMeta("HPG", "stock", "HOSE", 0),
    "41I1GC000": InstrumentMeta("41I1GC000", "future", "HNX", 1),
    "VNINDEX": InstrumentMeta("VNINDEX", "index", "INDEX", 2),
    "VN30": InstrumentMeta("VN30", "index", "INDEX", 2),
    "HNXINDEX": InstrumentMeta("HNXINDEX", "index", "INDEX", 2),
    **{f"S{n:03d}": InstrumentMeta(f"S{n:03d}", "stock", "HOSE", 0) for n in range(450)},
}
FAST = DnseStreamOptions(
    ping_interval_s=0.05,
    liveness_timeout_s=0.3,
    handshake_timeout_s=0.3,
    max_connection_age_s=3600.0,
)


class FixedClock:
    def now(self) -> datetime.datetime:
        return NOW

    def trading_date(self) -> datetime.date:
        return NOW.date()


def _trade(row: dict[str, Any]) -> dict[str, Any]:
    """A REST row reshaped as a stream `tick_extra` message."""
    return {**row, "T": "te"}


class FakeSocket:
    """Server side of one connection: welcome, auth reply, then the scripted frames."""

    def __init__(
        self,
        script: list[object] | None = None,
        *,
        answer_pings: bool = True,
        auth_reply: dict[str, Any] | None = None,
    ) -> None:
        self.inbound: asyncio.Queue[object] = asyncio.Queue()
        self.sent: list[dict[str, Any]] = []
        self._script = script or []
        self._answer_pings = answer_pings
        self._auth_reply = auth_reply or {"action": "auth_success", "user_id": "<REDACTED>"}
        self.push({"action": "welcome", "session_id": "conn_1", "timestamp": 1})

    def push(self, item: object) -> None:
        self.inbound.put_nowait(msgpack.packb(item) if isinstance(item, dict) else item)

    async def send(self, data: bytes) -> None:
        message = msgpack.unpackb(data)
        self.sent.append(message)
        action = message.get("action")
        if action == "auth":
            self.push(self._auth_reply)
        elif action == "subscribe":
            for item in self._script:
                self.push(item)
        elif action == "ping" and self._answer_pings:
            self.push({"action": "pong", "timestamp": 1})

    async def recv(self) -> object:
        item = await self.inbound.get()
        if isinstance(item, Exception):
            raise item
        return item

    def actions(self) -> list[str]:
        return [message["action"] for message in self.sent]


class FakeConnector:
    def __init__(self, sockets: list[FakeSocket]) -> None:
        self.sockets = sockets
        self.opened: list[FakeSocket] = []

    def __call__(self, url: str) -> Any:
        @asynccontextmanager
        async def connection() -> AsyncIterator[FakeSocket]:
            socket = self.sockets.pop(0) if self.sockets else FakeSocket(answer_pings=True)
            self.opened.append(socket)
            yield socket

        return connection()


class FakeHistory:
    def __init__(
        self, rows: list[TradeRow] | Exception, errors: dict[str, Exception] | None = None
    ) -> None:
        self._rows = rows
        self._errors = errors or {}
        self.calls: list[tuple[str, int, int]] = []

    def trades(self, symbol: str, since_ms: int, until_ms: int) -> list[TradeRow]:
        self.calls.append((symbol, since_ms, until_ms))
        if isinstance(self._rows, Exception):
            raise self._rows
        if symbol in self._errors:
            raise self._errors[symbol]
        return [row for row in self._rows if row["symbol"] == symbol]


async def _no_sleep(_seconds: float) -> None:
    await asyncio.sleep(0)


class FakeSessions:
    def __init__(self) -> None:
        self.calls = 0

    def current_sessions(self) -> list[SessionEvent]:
        self.calls += 1
        return [SessionEvent(v=1, kind="session", market="HOSE", phase=Phase.CONT, ts=self.calls)]


class RecordingSleep:
    def __init__(self) -> None:
        self.delays: list[float] = []

    async def __call__(self, seconds: float) -> None:
        self.delays.append(seconds)
        await asyncio.sleep(0)


def _source(
    connector: FakeConnector,
    symbols: list[str] | None = None,
    history: FakeHistory | None = None,
    options: DnseStreamOptions = FAST,
    sessions: FakeSessions | None = None,
    sleep: RecordingSleep | None = None,
    resume: BackfillResume | None = None,
) -> DnseStreamSource:
    return DnseStreamSource(
        CREDENTIALS,
        symbols or ["FPT"],
        instruments=INSTRUMENTS,
        history=history or FakeHistory([]),
        clock=FixedClock(),
        connect=connector,
        options=options,
        sleep=sleep or _no_sleep,
        sessions=sessions,
        resume=resume,
    )


def _collect(
    source: DnseStreamSource,
    until: Callable[[list[SourceItem]], bool],
    timeout_s: float = 2.0,
) -> list[SourceItem]:
    items: list[SourceItem] = []

    async def go() -> None:
        stream = source.stream()
        try:
            async with asyncio.timeout(timeout_s):
                async for item in stream:
                    items.append(item)
                    if until(items):
                        return
        finally:
            await stream.aclose()

    asyncio.run(go())
    return items


def _count(n: int) -> Callable[[list[SourceItem]], bool]:
    return lambda items: len(items) >= n


def _seqs(items: list[SourceItem]) -> list[int | None]:
    return [item.seq for item in items if isinstance(item, Tick)]


def test_auth_signature_is_hex_hmac_of_key_timestamp_nonce() -> None:
    message = auth_message(CREDENTIALS, NOW)
    expected = hmac.new(
        b"test-secret",
        f"test-key:{message['timestamp']}:{message['nonce']}".encode(),
        hashlib.sha256,
    ).hexdigest()
    assert message["action"] == "auth"
    assert message["api_key"] == "test-key"
    assert message["timestamp"] == int(NOW.timestamp())
    assert message["signature"] == expected


def test_shards_respect_the_pair_budget_and_put_symbolless_channels_once() -> None:
    symbols = [f"S{n:03d}" for n in range(450)] + ["VN30", "HNXINDEX", "41I1GC000"]
    shards = plan_shards(symbols, INSTRUMENTS, max_pairs=200, max_connections=10)
    assert [shard.pairs for shard in shards] == [200, 200, 57]
    channels = [channel for shard in shards for channel in shard.channels]
    assert "market_index.VN30.msgpack" in channels
    assert "market_index.HNX.msgpack" in channels
    assert sum(channel.startswith("session.") for channel in channels) == 4
    traded = [symbol for shard in shards for symbol in shard.trade_symbols]
    assert sorted(traded) == sorted([f"S{n:03d}" for n in range(450)] + ["41I1GC000"])


def test_subscribe_message_lists_trade_symbols_and_symbolless_channels() -> None:
    (shard,) = plan_shards(["FPT", "VN30"], INSTRUMENTS, max_pairs=200, max_connections=10)
    message = shard.subscribe_message("msgpack")
    assert message["action"] == "subscribe"
    assert {"name": "tick_extra.G1.msgpack", "symbols": ["FPT"]} in message["channels"]
    assert {"name": "market_index.VN30.msgpack", "symbols": []} in message["channels"]
    assert {"name": "session.STO.G1.msgpack", "symbols": []} in message["channels"]


def test_more_pairs_than_the_connection_limit_is_refused() -> None:
    symbols = [f"S{n:03d}" for n in range(450)]
    with pytest.raises(ValueError, match="connections"):
        plan_shards(symbols, INSTRUMENTS, max_pairs=200, max_connections=2)


def test_unknown_symbols_are_refused_because_the_server_accepts_anything() -> None:
    with pytest.raises(ValueError, match="NOTASYMBOL"):
        plan_shards(["FPT", "NOTASYMBOL"], INSTRUMENTS, max_pairs=200, max_connections=10)


def test_handshake_authenticates_subscribes_and_yields_mapped_events() -> None:
    socket = FakeSocket([_trade(FPT_ROWS[0]), STREAM["session_sto_continuous"]])
    items = _collect(_source(FakeConnector([socket])), _count(2))
    assert socket.actions()[:2] == ["auth", "subscribe"]
    tick, session = items
    assert isinstance(tick, Tick)
    assert (tick.src, tick.sym, tick.px, tick.vol, tick.seq) == ("dnse", "FPT", 44_900, 200, 20)
    assert isinstance(session, SessionEvent)


def test_server_ping_is_answered_with_pong_echoing_its_timestamp() -> None:
    socket = FakeSocket([{"action": "ping", "timestamp": 1795486163495}, _trade(FPT_ROWS[0])])
    _collect(_source(FakeConnector([socket])), _count(1))
    assert {"action": "pong", "timestamp": 1795486163495} in socket.sent


def test_pongs_and_server_pings_are_reported_as_heartbeats() -> None:
    """M2: liveness for the failover while no trade flows (ATO/ATC)."""
    socket = FakeSocket([{"action": "ping", "timestamp": 7}])
    items = _collect(_source(FakeConnector([socket])), _count(2))
    assert items[:2] == [HEARTBEAT, HEARTBEAT]


def test_client_sends_its_own_pings() -> None:
    socket = FakeSocket()

    async def go() -> None:
        stream = _source(FakeConnector([socket])).stream()
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(0.3):
                async for _item in stream:
                    pass  # pongs come back as heartbeats; keep reading until the timeout
        await stream.aclose()

    asyncio.run(go())
    assert socket.actions().count("ping") >= 2


def test_silent_server_trips_the_liveness_timeout_and_reconnects() -> None:
    silent = FakeSocket([_trade(FPT_ROWS[0])], answer_pings=False)
    connector = FakeConnector([silent, FakeSocket([_trade(FPT_ROWS[1])])])
    items = _collect(_source(connector), _count(3))
    assert items[1] is DISCONNECTED
    assert len(connector.opened) == 2
    assert _seqs(items) == [20, 50]


def test_reconnect_backfills_missed_trades_from_rest_without_duplicates() -> None:
    first = FakeSocket([_trade(FPT_ROWS[0]), OSError("connection reset")])
    second = FakeSocket([_trade(FPT_ROWS[2]), _trade({**FPT_ROWS[2], "totalVolumeTraded": 90})])
    history = FakeHistory(FPT_ROWS)  # 20 (already seen), 50 (missed), 70 (also comes live)
    items = _collect(_source(FakeConnector([first, second]), history=history), _count(5))
    assert items[1] is DISCONNECTED
    assert _seqs(items) == [20, 50, 70, 90]
    assert len(history.calls) == 1
    symbol, since_ms, _until = history.calls[0]
    first_tick = items[0]
    assert isinstance(first_tick, Tick)
    assert (symbol, since_ms) == ("FPT", first_tick.ts)


def test_backfill_failure_is_logged_and_the_live_feed_continues() -> None:
    first = FakeSocket([_trade(FPT_ROWS[0]), OSError("connection reset")])
    second = FakeSocket([_trade(FPT_ROWS[2])])
    history = FakeHistory(SourceUnavailable("HTTP 429"))
    items = _collect(_source(FakeConnector([first, second]), history=history), _count(3))
    assert _seqs(items) == [20, 70]


def test_first_connection_does_not_backfill() -> None:
    history = FakeHistory(FPT_ROWS)
    _collect(
        _source(FakeConnector([FakeSocket([_trade(FPT_ROWS[0])])]), history=history), _count(1)
    )
    assert history.calls == []


NOW_MS = int(NOW.timestamp() * 1000)


def test_first_connection_backfills_from_the_persisted_mark_after_a_restart() -> None:
    """I6: a mid-session restart must not leave a gap until the first reconnect."""
    history = FakeHistory(FPT_ROWS)
    mark_ms = NOW_MS - 600_000
    resume = BackfillResume(from_ms={"FPT": mark_ms}, session_open_ms=NOW_MS - 3_600_000)
    # HPG first: it yields no ticks, so its backfill call is guaranteed to have happened
    # before FPT's three ticks end the collection (FPT first raced on slower machines).
    items = _collect(
        _source(
            FakeConnector([FakeSocket([])]), symbols=["HPG", "FPT"], history=history, resume=resume
        ),
        _count(3),
    )
    assert _seqs(items) == [20, 50, 70]
    assert [(symbol, since) for symbol, since, _until in history.calls] == [
        ("HPG", NOW_MS - 3_600_000),  # no mark: from the session open
        ("FPT", mark_ms),
    ]


def test_first_connection_before_the_open_does_not_backfill() -> None:
    history = FakeHistory(FPT_ROWS)
    resume = BackfillResume(from_ms={}, session_open_ms=NOW_MS + 60_000)
    _collect(
        _source(FakeConnector([FakeSocket([_trade(FPT_ROWS[0])])]), history=history, resume=resume),
        _count(1),
    )
    assert history.calls == []


def test_dnse_stream_is_seq_deduplicated() -> None:
    assert _source(FakeConnector([])).seq_dedupe is True


def test_rejected_auth_stops_the_stream() -> None:
    reply = {"action": "error", "code": "AUTH_FAILED", "message": "invalid signature"}
    socket = FakeSocket(auth_reply=reply)
    with pytest.raises(DnseStreamAuthError, match="invalid signature"):
        _collect(_source(FakeConnector([socket])), _count(1))


def test_clock_skew_auth_rejection_retries_with_backoff_and_logs_hint_once(
    caplog: pytest.LogCaptureFixture,
) -> None:
    skew_reply = {
        "action": "error",
        "code": "AUTH_FAILED",
        "message": "timestamp outside valid window (±5 minutes)",
    }
    sockets = [
        FakeSocket(auth_reply=skew_reply),
        FakeSocket(auth_reply=skew_reply),
        FakeSocket([_trade(FPT_ROWS[0])]),
    ]
    sleep = RecordingSleep()
    with caplog.at_level(logging.WARNING, logger="gemtrade_data.realtime.dnse_stream"):
        items = _collect(_source(FakeConnector(sockets), sleep=sleep), lambda x: len(_seqs(x)) >= 1)
    assert _seqs(items) == [20]
    assert len(sleep.delays) == 2
    skew_logs = [r.getMessage() for r in caplog.records if "clock" in r.getMessage().lower()]
    assert len(skew_logs) == 1


def test_connection_expired_reconnects_without_reporting_a_disconnect() -> None:
    expired = {"action": "connection_expired", "code": "MAX_DURATION_EXCEEDED"}
    first = FakeSocket([_trade(FPT_ROWS[0]), expired])
    connector = FakeConnector([first, FakeSocket([_trade(FPT_ROWS[2])])])
    history = FakeHistory(FPT_ROWS)
    items = _collect(_source(connector, history=history), _count(3))
    assert DISCONNECTED not in items
    assert _seqs(items) == [20, 50, 70]
    assert len(connector.opened) == 2


def test_connection_is_rolled_over_before_the_age_cap() -> None:
    options = DnseStreamOptions(
        ping_interval_s=0.05, liveness_timeout_s=1.0, max_connection_age_s=0.15
    )
    connector = FakeConnector(
        [FakeSocket([_trade(FPT_ROWS[0])]), FakeSocket([_trade(FPT_ROWS[1])])]
    )
    items = _collect(_source(connector, options=options), lambda found: len(_seqs(found)) >= 2)
    assert DISCONNECTED not in items
    assert len(connector.opened) >= 2


def test_garbage_frames_are_skipped_and_counted() -> None:
    socket = FakeSocket([b"\xc1not msgpack", {"T": "zz"}, _trade(FPT_ROWS[0])])
    source = _source(FakeConnector([socket]))
    items = _collect(source, _count(1))
    assert _seqs(items) == [20]
    assert source.skipped == {"undecodable": 1, "unhandled_type:zz": 1}


def test_every_connection_seeds_session_phases_from_rest() -> None:
    first = FakeSocket([OSError("connection reset")])
    second = FakeSocket([_trade(FPT_ROWS[0])])
    sessions = FakeSessions()
    items = _collect(
        _source(FakeConnector([first, second]), sessions=sessions),
        lambda found: _seqs(found) == [20],
    )
    seeded = [item.ts for item in items if isinstance(item, SessionEvent)]
    assert seeded == [1, 2]
    assert sessions.calls == 2


def test_only_the_shard_with_session_channels_seeds() -> None:
    symbols = [f"S{n:03d}" for n in range(300)]
    sessions = FakeSessions()
    sockets = [FakeSocket([_trade({**FPT_ROWS[0], "symbol": "S000"})]), FakeSocket()]
    _collect(_source(FakeConnector(sockets), symbols, sessions=sessions), _count(2))
    assert sessions.calls == 1


def test_symbol_unknown_to_dnse_rest_is_dropped_from_backfill_and_resubscription() -> None:
    first = FakeSocket([_trade(FPT_ROWS[0]), OSError("connection reset")])
    second = FakeSocket([OSError("connection reset")])
    third = FakeSocket([_trade({**FPT_ROWS[2], "totalVolumeTraded": 90})])
    history = FakeHistory(FPT_ROWS, errors={"HPG": SourceSymbolError("invalid symbol")})
    connector = FakeConnector([first, second, third])
    items = _collect(
        _source(connector, ["FPT", "HPG"], history=history),
        lambda found: 90 in _seqs(found),
    )
    assert _seqs(items) == [20, 50, 70, 90]
    assert [call[0] for call in history.calls].count("HPG") == 1
    last_subscribe = [m for m in third.sent if m["action"] == "subscribe"][-1]
    trade_channel = next(
        c for c in last_subscribe["channels"] if c["name"].startswith("tick_extra")
    )
    assert trade_channel["symbols"] == ["FPT"]


def test_planned_rollover_waits_and_backs_off_when_it_repeats() -> None:
    expired = {"action": "connection_expired", "code": "MAX_DURATION_EXCEEDED"}
    sockets = [FakeSocket([expired]) for _ in range(3)] + [FakeSocket([_trade(FPT_ROWS[0])])]
    sleep = RecordingSleep()
    options = DnseStreamOptions(ping_interval_s=0.05, liveness_timeout_s=1.0, rollover_delay_s=0.5)
    items = _collect(_source(FakeConnector(sockets), options=options, sleep=sleep), _count(1))
    assert DISCONNECTED not in items
    first, second, third = sleep.delays[:3]
    assert first == 0.5
    assert 0.5 < second < third


def test_dnse_sessions_are_authoritative() -> None:
    assert _source(FakeConnector([])).authoritative_sessions is True


def test_vnindex_is_always_subscribed_for_liveness() -> None:
    """Auctions have no trades; VNINDEX snapshots (~5 s) are the data frames that prove the
    feed alive, so the source subscribes it even when not requested."""
    channels = [c for shard in _source(FakeConnector([]), ["FPT"]).shards for c in shard.channels]
    assert "market_index.VNINDEX.msgpack" in channels
