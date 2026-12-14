from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import psycopg
import pytest
import redis
from conftest import seed_us_symbol

from gemtrade_data.contracts._generated import BarEvent, Quote
from gemtrade_data.international.alpaca_client import AlpacaBar
from gemtrade_data.international.alpaca_stream import (
    AlpacaIexStream,
    AlpacaStreamOptions,
    PgRealtimeBarsStore,
)
from gemtrade_data.international.freshness import Freshness, SessionWindow
from gemtrade_data.international.seed import US_REALTIME_COUNT, load_us_universe_csv
from gemtrade_data.international.symbols import to_alpaca
from gemtrade_data.realtime.processor import BARS_STREAM, bar_channel

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "alpaca"
ET = ZoneInfo("America/New_York")
TRADING_DAY = datetime(2030, 1, 2, tzinfo=UTC).date()
US_REALTIME_SYMBOLS = [row.symbol for row in load_us_universe_csv() if row.realtime]


def _load_jsonl(filename: str) -> list[Any]:
    lines = (FIXTURES_DIR / filename).read_text(encoding="utf-8").splitlines()
    return [json.loads(line) for line in lines if line.strip()]


class FakeWebSocket:
    """In-memory WS matching Alpaca Market Data v2 framing."""

    def __init__(
        self,
        frames: list[Any],
        *,
        on_subscribe: list[Any] | None = None,
        on_empty: Callable[[], None] | None = None,
    ) -> None:
        self.inbound: asyncio.Queue[object] = asyncio.Queue()
        self.sent: list[dict[str, Any]] = []
        self._frames = list(frames)
        self._on_subscribe = list(on_subscribe or [])
        self._on_empty = on_empty
        self.closed = False
        # Push any initial banner / pre-auth frames (e.g. {"T":"success","msg":"connected"}).
        while self._frames and _is_connected_banner(self._frames[0]):
            self.inbound.put_nowait(json.dumps(self._frames.pop(0)))

    async def send(self, raw: str) -> None:
        msg = json.loads(raw)
        self.sent.append(msg)
        action = msg.get("action")
        if action == "auth":
            while self._frames and _is_auth_response(self._frames[0]):
                self.inbound.put_nowait(json.dumps(self._frames.pop(0)))
        elif action == "subscribe":
            for frame in self._frames:
                self.inbound.put_nowait(json.dumps(frame))
            self._frames.clear()
            for frame in self._on_subscribe:
                self.inbound.put_nowait(json.dumps(frame))
            self._on_subscribe.clear()

    async def recv(self) -> str:
        if self.inbound.empty() and self._frames:
            for frame in self._frames:
                self.inbound.put_nowait(json.dumps(frame))
            self._frames.clear()
        if self.inbound.empty():
            if self._on_empty is not None:
                self._on_empty()
            raise EOFError("stream ended")
        item = await self.inbound.get()
        if isinstance(item, Exception):
            raise item
        return str(item)

    async def close(self) -> None:
        self.closed = True


def _is_connected_banner(frame: Any) -> bool:
    items = frame if isinstance(frame, list) else [frame]
    return any(item.get("T") == "success" and item.get("msg") == "connected" for item in items)


def _is_auth_response(frame: Any) -> bool:
    items = frame if isinstance(frame, list) else [frame]
    return any(
        (item.get("T") == "success" and item.get("msg") == "authenticated")
        or item.get("T") == "error"
        for item in items
    )


class FakeWsConnector:
    def __init__(self, sockets: list[FakeWebSocket]) -> None:
        self._sockets = list(sockets)
        self.opened: list[FakeWebSocket] = []
        self.urls: list[str] = []

    def __call__(self, url: str) -> Any:
        self.urls.append(url)

        @asynccontextmanager
        async def _connect() -> AsyncIterator[FakeWebSocket]:
            if not self._sockets:
                raise ConnectionError("no more fake sockets")
            sock = self._sockets.pop(0)
            self.opened.append(sock)
            yield sock

        return _connect()


class RecordingRestClient:
    def __init__(self, responses: dict[str, list[AlpacaBar]] | Exception | None = None) -> None:
        self._responses = responses if responses is not None else {}
        self.calls: list[tuple[list[str], str, datetime, datetime, str]] = []
        self.events: list[str] = []

    async def bars(
        self,
        symbols: Sequence[str],
        timeframe: str,
        start: datetime,
        end: datetime,
        feed: str = "sip",
    ) -> dict[str, list[AlpacaBar]]:
        self.events.append("rest_backfill")
        self.calls.append((list(symbols), timeframe, start, end, feed))
        if isinstance(self._responses, Exception):
            raise self._responses
        return {sym: list(self._responses.get(sym, [])) for sym in symbols}


class InMemoryBarsStore:
    def __init__(self, last_bars: dict[str, datetime] | None = None) -> None:
        self.last_bars = dict(last_bars or {})
        self.upserted: list[Any] = []

    def last_1m_bar_times(self, symbols: Sequence[str]) -> dict[str, datetime]:
        return {sym: self.last_bars[sym] for sym in symbols if sym in self.last_bars}

    def upsert_bars_1m(self, rows: Sequence[Any]) -> None:
        self.upserted.extend(rows)
        for row in rows:
            prev = self.last_bars.get(row.symbol)
            if prev is None or row.ts > prev:
                self.last_bars[row.symbol] = row.ts


def _seed_realtime_symbols(db_conn: psycopg.Connection, symbols: Sequence[str]) -> None:
    seed_us_symbol(db_conn, trading_date=TRADING_DAY, is_trading_day=True)
    for sym in symbols:
        db_conn.execute(
            """
            INSERT INTO instruments (
              symbol, exchange, name, kind, price_scale, status, market, currency
            )
            VALUES (%s, 'NASDAQ', %s, 'stock', 2, 'listed', 'us', 'USD')
            ON CONFLICT (symbol) DO NOTHING
            """,
            (sym, sym),
        )


def _open_session(_market: str, moment: datetime) -> SessionWindow | None:
    return SessionWindow(
        opens_at=moment - timedelta(hours=1),
        closes_at=moment + timedelta(hours=4),
    )


@pytest.mark.redis
def test_stream_auth_and_subscribes_all_30_us_realtime_with_to_alpaca(
    valkey_us: redis.Redis,
) -> None:
    assert len(US_REALTIME_SYMBOLS) == US_REALTIME_COUNT
    sock = FakeWebSocket(
        [
            [{"T": "success", "msg": "connected"}],
            [{"T": "success", "msg": "authenticated"}],
            [
                {
                    "T": "subscription",
                    "trades": [to_alpaca(s) for s in US_REALTIME_SYMBOLS],
                    "bars": [to_alpaca(s) for s in US_REALTIME_SYMBOLS],
                }
            ],
        ]
    )
    connector = FakeWsConnector([sock])
    stop = asyncio.Event()

    async def fake_sleep(_seconds: float) -> None:
        stop.set()

    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=US_REALTIME_SYMBOLS,
        rest_client=RecordingRestClient(),
        store=InMemoryBarsStore(),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        clock=lambda: datetime(2030, 1, 2, 14, 30, tzinfo=UTC),
        connect=connector,
        sleep=fake_sleep,
    )
    asyncio.run(stream.run(stop_event=stop))

    assert len(connector.opened) == 1
    assert sock.sent[0] == {"action": "auth", "key": "PK-TEST", "secret": "SK-TEST"}
    expected_alpaca = [to_alpaca(s) for s in US_REALTIME_SYMBOLS]
    assert "BRK.B" in expected_alpaca
    assert sock.sent[1] == {
        "action": "subscribe",
        "trades": expected_alpaca,
        "bars": expected_alpaca,
    }


@pytest.mark.db
@pytest.mark.redis
def test_stream_bar_upserts_1m_publishes_valkey_and_marks_freshness_realtime(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    _seed_realtime_symbols(db_conn, ["AAPL.US", "BRK.B.US"])
    frames = _load_jsonl("stream_bars_trades.jsonl")
    bar_only_frames = [
        f
        for f in frames
        if any(item.get("T") != "t" for item in (f if isinstance(f, list) else [f]))
    ]
    stop = asyncio.Event()
    sock = FakeWebSocket(bar_only_frames, on_empty=stop.set)
    connector = FakeWsConnector([sock])
    now = datetime(2030, 1, 2, 14, 31, 1, tzinfo=UTC)

    async def fake_sleep(_seconds: float) -> None:
        stop.set()

    pubsub = valkey_us.pubsub()
    pubsub.subscribe(bar_channel("AAPL.US"), bar_channel("BRK.B.US"))
    pubsub.get_message(timeout=2)
    pubsub.get_message(timeout=2)

    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US", "BRK.B.US"],
        rest_client=RecordingRestClient(),
        store=PgRealtimeBarsStore(db_conn),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        clock=lambda: now,
        connect=connector,
        sleep=fake_sleep,
    )
    asyncio.run(stream.run(stop_event=stop))

    # Postgres ohlcv_1m + latest_prices with ROUND_HALF_UP cents
    row_aapl = db_conn.execute(
        "SELECT open, high, low, close, volume FROM ohlcv_1m WHERE symbol = 'AAPL.US'"
    ).fetchone()
    assert row_aapl == (34101, 34152, 34081, 34150, 13576)

    row_brk = db_conn.execute(
        "SELECT open, high, low, close, volume FROM ohlcv_1m WHERE symbol = 'BRK.B.US'"
    ).fetchone()
    # 562.835 -> 56284, 561.905 -> 56191
    assert row_brk == (56284, 56321, 56191, 56318, 2812)

    latest = db_conn.execute(
        "SELECT symbol, close FROM latest_prices "
        "WHERE symbol IN ('AAPL.US', 'BRK.B.US') ORDER BY symbol"
    ).fetchall()
    assert latest == [("AAPL.US", 34150), ("BRK.B.US", 56318)]

    # Valkey stream md:bars:1m
    entries = valkey_us.xrange(BARS_STREAM)
    assert len(entries) == 2
    _, fields0 = entries[0]
    assert fields0["v"] == "1"
    assert fields0["sym"] == "AAPL.US"
    assert fields0["closed"] == "true"
    bar_start_ms = int(datetime(2026, 12, 11, 14, 30, tzinfo=UTC).timestamp() * 1000)
    assert json.loads(fields0["b"]) == [bar_start_ms, 34101, 34152, 34081, 34150, 13576]

    # Valkey hash bar1m:{sym} & pub/sub bar:{sym}:1m
    raw_hash = valkey_us.hget("bar1m:AAPL.US", "json")
    assert raw_hash is not None
    evt = BarEvent.model_validate_json(raw_hash)
    assert evt.sym == "AAPL.US"
    assert evt.closed is True

    published: dict[str, BarEvent] = {}
    for _ in range(4):
        msg = pubsub.get_message(timeout=1.0)
        if msg and msg.get("type") == "message":
            parsed = BarEvent.model_validate_json(msg["data"])
            published[parsed.sym] = parsed
    assert set(published) == {"AAPL.US", "BRK.B.US"}

    # Freshness: realtime with bar_end (14:31:00Z)
    assert valkey_us.hgetall("fresh:AAPL.US") == {
        "class": "realtime",
        "asOf": "2026-12-11T14:31:00Z",
    }


@pytest.mark.redis
def test_stream_trades_coalesced_5_in_1s_to_single_quote_and_q_publish(
    valkey_us: redis.Redis,
) -> None:
    frames = _load_jsonl("stream_bars_trades.jsonl")
    trade_only_frames = [
        f
        for f in frames
        if any(item.get("T") != "b" for item in (f if isinstance(f, list) else [f]))
    ]
    sock = FakeWebSocket(trade_only_frames)
    connector = FakeWsConnector([sock])
    stop = asyncio.Event()

    async def fake_sleep(_seconds: float) -> None:
        # Let EOF drain flush once, then stop reconnect loop.
        stop.set()

    pubsub = valkey_us.pubsub()
    pubsub.subscribe("q:AAPL.US", "q:BRK.B.US")
    pubsub.get_message(timeout=2)
    pubsub.get_message(timeout=2)

    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US", "BRK.B.US"],
        rest_client=RecordingRestClient(),
        store=InMemoryBarsStore(),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        clock=lambda: datetime(2026, 12, 11, 14, 30, 1, tzinfo=UTC),
        connect=connector,
        sleep=fake_sleep,
    )
    asyncio.run(stream.run(stop_event=stop))

    aapl_msgs: list[Quote] = []
    for _ in range(10):
        msg = pubsub.get_message(timeout=0.2)
        if msg and msg.get("type") == "message" and msg.get("channel") == "q:AAPL.US":
            aapl_msgs.append(Quote.model_validate_json(msg["data"]))

    # 5 trades in 1s -> exactly 1 quote publish with the last trade price (341.045 -> 34105)
    assert len(aapl_msgs) == 1
    q = aapl_msgs[0]
    assert q.sym == "AAPL.US"
    assert q.px == 34105
    assert q.open == 34101
    assert q.high == 34120
    assert q.low == 34095
    assert q.vol == 550
    assert q.bid == []
    assert q.ask == []

    stored_json = valkey_us.hget("quote:AAPL.US", "json")
    assert stored_json is not None
    assert Quote.model_validate_json(stored_json) == q


@pytest.mark.db
@pytest.mark.redis
def test_stream_disconnect_marks_delayed_and_reconnect_backfills_1m_before_resume(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    _seed_realtime_symbols(db_conn, US_REALTIME_SYMBOLS)
    first_bar = [
        {
            "T": "b",
            "S": "AAPL",
            "o": 340.0,
            "h": 341.0,
            "l": 339.5,
            "c": 340.5,
            "v": 1000,
            "t": "2026-12-11T14:29:00Z",
        }
    ]
    resumed_bar = [
        {
            "T": "b",
            "S": "AAPL",
            "o": 341.68,
            "h": 342.0,
            "l": 341.5,
            "c": 341.9,
            "v": 5000,
            "t": "2026-12-11T14:32:00Z",
        }
    ]
    sock1 = FakeWebSocket(
        [
            [{"T": "success", "msg": "connected"}],
            [{"T": "success", "msg": "authenticated"}],
            [{"T": "subscription", "trades": ["AAPL"], "bars": ["AAPL"]}],
            first_bar,
        ]
    )
    sock2 = FakeWebSocket(
        [
            [{"T": "success", "msg": "connected"}],
            [{"T": "success", "msg": "authenticated"}],
            [{"T": "subscription", "trades": ["AAPL"], "bars": ["AAPL"]}],
            resumed_bar,
        ]
    )

    pages = json.loads((FIXTURES_DIR / "bars_1min_iex.json").read_text(encoding="utf-8"))["pages"]
    rest_bars = {
        "AAPL.US": [
            AlpacaBar(
                datetime(2026, 12, 11, 14, 30, tzinfo=UTC), 34105, 34152, 34081, 34150, 13576
            ),
            AlpacaBar(datetime(2026, 12, 11, 14, 31, tzinfo=UTC), 34150, 34175, 34132, 34168, 9410),
        ]
    }
    assert pages[0]["bars"]["AAPL"][0]["t"] == "2026-12-11T14:30:00Z"
    rest_client = RecordingRestClient(rest_bars)

    events: list[str] = []
    active_delayed: set[str] = set()
    stop = asyncio.Event()
    disconnect_checked = False

    async def fake_sleep(_seconds: float) -> None:
        nonlocal disconnect_checked
        if not disconnect_checked:
            disconnect_checked = True
            # Right after 1st disconnect, all 30 US_REALTIME symbols must be delayed & queued.
            assert valkey_us.hget("fresh:AAPL.US", "class") == "delayed"
            assert valkey_us.hget("fresh:MRK.US", "class") == "delayed"
            assert set(US_REALTIME_SYMBOLS).issubset(active_delayed)
            events.append("delayed_on_disconnect")
        else:
            stop.set()

    class _TrackingConnector(FakeWsConnector):
        def __call__(self, url: str) -> Any:
            events.append(f"connect_{len(self.opened) + 1}")
            return super().__call__(url)

    connector = _TrackingConnector([sock1, sock2])
    now = datetime(2026, 12, 11, 14, 32, 10, tzinfo=UTC)
    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=US_REALTIME_SYMBOLS,
        rest_client=rest_client,
        store=PgRealtimeBarsStore(db_conn),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        active_delayed_symbols=active_delayed,
        clock=lambda: now,
        connect=connector,
        sleep=fake_sleep,
    )
    asyncio.run(stream.run(stop_event=stop))

    assert disconnect_checked
    assert len(rest_client.calls) == 1
    syms_called, tf, start, end, feed = rest_client.calls[0]
    assert tf == "1Min"
    assert feed == "iex"
    assert "AAPL.US" in syms_called
    assert start == datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    assert end == now

    # Backfill happened on reconnect BEFORE sock2 subscribed / resumed bars
    assert sock2.sent[0]["action"] == "auth"
    assert sock2.sent[1]["action"] == "subscribe"
    rows = db_conn.execute(
        "SELECT ts, close FROM ohlcv_1m WHERE symbol = 'AAPL.US' ORDER BY ts"
    ).fetchall()
    assert [r[0] for r in rows] == [
        datetime(2026, 12, 11, 14, 29, tzinfo=UTC),
        datetime(2026, 12, 11, 14, 30, tzinfo=UTC),
        datetime(2026, 12, 11, 14, 31, tzinfo=UTC),
        datetime(2026, 12, 11, 14, 32, tzinfo=UTC),
    ]


@pytest.mark.redis
def test_stream_401_stops_stream_logs_check_key_never_logs_secret(
    valkey_us: redis.Redis, caplog: pytest.LogCaptureFixture
) -> None:
    frames = _load_jsonl("stream_auth_401.jsonl")
    connector = FakeWsConnector([FakeWebSocket(frames)])
    active_delayed: set[str] = set()
    secret_sentinel = "SUPER_SECRET_NEVER_LOG_ME"
    key_sentinel = "PK-NEVER-LOG-ME"

    stream = AlpacaIexStream(
        key_sentinel,
        secret_sentinel,
        symbols=US_REALTIME_SYMBOLS,
        rest_client=RecordingRestClient(),
        store=InMemoryBarsStore(),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        active_delayed_symbols=active_delayed,
        clock=lambda: datetime(2030, 1, 2, 14, 30, tzinfo=UTC),
        connect=connector,
        sleep=asyncio.sleep,
    )
    with caplog.at_level(logging.WARNING):
        outcome = asyncio.run(stream.run())

    assert outcome == "auth_failed"
    assert "check ALPACA_API_KEY" in caplog.text
    assert secret_sentinel not in caplog.text
    assert key_sentinel not in caplog.text
    assert set(US_REALTIME_SYMBOLS).issubset(active_delayed)
    assert valkey_us.hget("fresh:AAPL.US", "class") == "delayed"


@pytest.mark.redis
def test_stream_406_recovers_when_retry_succeeds(valkey_us: redis.Redis) -> None:
    frames_406 = _load_jsonl("stream_error_406.jsonl")
    stop = asyncio.Event()
    ok_sock = FakeWebSocket(
        [
            [{"T": "success", "msg": "connected"}],
            [{"T": "success", "msg": "authenticated"}],
            [{"T": "subscription", "trades": ["AAPL"], "bars": ["AAPL"]}],
        ],
        on_empty=stop.set,
    )
    connector = FakeWsConnector([FakeWebSocket(frames_406), ok_sock])
    active_delayed: set[str] = set()
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US"],
        rest_client=RecordingRestClient(),
        store=InMemoryBarsStore(),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        active_delayed_symbols=active_delayed,
        clock=lambda: datetime(2030, 1, 2, 14, 30, tzinfo=UTC),
        connect=connector,
        sleep=fake_sleep,
        options=AlpacaStreamOptions(max_406_retries=1),
    )
    outcome = asyncio.run(stream.run(stop_event=stop))

    assert outcome == "stopped"
    assert len(connector.opened) == 2
    assert len(sleeps) == 1
    assert "AAPL.US" not in active_delayed


@pytest.mark.redis
def test_stream_406_backs_off_retries_once_then_switches_to_delayed(
    valkey_us: redis.Redis,
) -> None:
    frames = _load_jsonl("stream_error_406.jsonl")
    connector = FakeWsConnector([FakeWebSocket(frames), FakeWebSocket(frames)])
    active_delayed: set[str] = set()
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=US_REALTIME_SYMBOLS,
        rest_client=RecordingRestClient(),
        store=InMemoryBarsStore(),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        active_delayed_symbols=active_delayed,
        clock=lambda: datetime(2030, 1, 2, 14, 30, tzinfo=UTC),
        connect=connector,
        sleep=fake_sleep,
        options=AlpacaStreamOptions(max_406_retries=1),
    )
    outcome = asyncio.run(stream.run())

    assert outcome == "limit_fallback"
    assert len(connector.opened) == 2
    assert len(sleeps) == 1
    assert sleeps[0] > 0
    assert set(US_REALTIME_SYMBOLS).issubset(active_delayed)
    assert valkey_us.hget("fresh:AAPL.US", "class") == "delayed"


@pytest.mark.redis
def test_stream_backfill_skips_forming_bar_clamps_to_session_open_and_runs_mid_session(
    valkey_us: redis.Redis,
) -> None:
    session_open = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    now = datetime(2026, 12, 11, 14, 31, 30, tzinfo=UTC)
    stale_prior_day = datetime(2026, 12, 10, 20, 59, tzinfo=UTC)
    store = InMemoryBarsStore(last_bars={"AAPL.US": stale_prior_day})

    # REST returns a completed bar (14:30 -> 14:31 <= now) and a forming bar (14:31 -> 14:32 > now).
    rest_client = RecordingRestClient(
        {
            "AAPL.US": [
                AlpacaBar(
                    datetime(2026, 12, 11, 14, 30, tzinfo=UTC), 34100, 34150, 34080, 34120, 500
                ),
                AlpacaBar(
                    datetime(2026, 12, 11, 14, 31, tzinfo=UTC), 34120, 34200, 34110, 34190, 250
                ),
            ],
            "BRK.B.US": [
                AlpacaBar(
                    datetime(2026, 12, 11, 14, 30, tzinfo=UTC), 56200, 56300, 56150, 56250, 120
                ),
            ],
        }
    )
    stop = asyncio.Event()
    sock = FakeWebSocket(
        [
            [{"T": "success", "msg": "connected"}],
            [{"T": "success", "msg": "authenticated"}],
            [{"T": "subscription", "trades": ["AAPL", "BRK.B"], "bars": ["AAPL", "BRK.B"]}],
        ],
        on_empty=stop.set,
    )
    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US", "BRK.B.US"],
        rest_client=rest_client,
        store=store,
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        clock=lambda: now,
        connect=FakeWsConnector([sock]),
        sleep=asyncio.sleep,
        session_open_lookup=lambda _moment: session_open,
    )
    outcome = asyncio.run(stream.run(stop_event=stop))

    assert outcome == "stopped"
    assert len(rest_client.calls) == 1
    syms_called, tf, start, end, feed = rest_client.calls[0]
    assert set(syms_called) == {"AAPL.US", "BRK.B.US"}
    assert tf == "1Min"
    assert feed == "iex"
    # Clamped to today's session_open (not prior-day 2026-12-10T21:00Z).
    assert start == session_open
    assert end == now

    # Only completed 14:30 bars are persisted/published; forming 14:31 bar is excluded.
    assert [(r.symbol, r.ts) for r in store.upserted] == [
        ("AAPL.US", datetime(2026, 12, 11, 14, 30, tzinfo=UTC)),
        ("BRK.B.US", datetime(2026, 12, 11, 14, 30, tzinfo=UTC)),
    ]
    assert valkey_us.hgetall("fresh:AAPL.US") == {
        "class": "realtime",
        "asOf": "2026-12-11T14:31:00Z",
    }


@pytest.mark.redis
def test_stream_quotebook_rolls_over_across_us_trading_days(valkey_us: redis.Redis) -> None:
    stop = asyncio.Event()
    day1_trade = [{"T": "t", "S": "AAPL", "p": 100.0, "s": 50, "t": "2030-01-02T20:00:00Z"}]
    day2_trade = [{"T": "t", "S": "AAPL", "p": 105.0, "s": 20, "t": "2030-01-03T14:35:00Z"}]
    stale_day1_trade = [{"T": "t", "S": "AAPL", "p": 99.0, "s": 999, "t": "2030-01-02T20:05:00Z"}]
    sock = FakeWebSocket(
        [
            [{"T": "success", "msg": "connected"}],
            [{"T": "success", "msg": "authenticated"}],
            [{"T": "subscription", "trades": ["AAPL"], "bars": ["AAPL"]}],
            day1_trade,
            day2_trade,
            stale_day1_trade,
        ],
        on_empty=stop.set,
    )
    pubsub = valkey_us.pubsub()
    pubsub.subscribe("q:AAPL.US")
    pubsub.get_message(timeout=2)

    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US"],
        rest_client=RecordingRestClient(),
        store=InMemoryBarsStore(),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        clock=lambda: datetime(2030, 1, 3, 14, 35, 1, tzinfo=UTC),
        connect=FakeWsConnector([sock]),
        sleep=asyncio.sleep,
    )
    asyncio.run(stream.run(stop_event=stop))

    quotes: list[Quote] = []
    for _ in range(6):
        msg = pubsub.get_message(timeout=0.2)
        if msg and msg.get("type") == "message":
            quotes.append(Quote.model_validate_json(msg["data"]))

    assert len(quotes) == 2
    assert (quotes[0].open, quotes[0].px, quotes[0].vol) == (10000, 10000, 50)
    # Day 2 resets QuoteBook cleanly and ignores out-of-order prior-day trades.
    assert (quotes[1].open, quotes[1].high, quotes[1].low, quotes[1].px, quotes[1].vol) == (
        10500,
        10500,
        10500,
        10500,
        20,
    )


@pytest.mark.redis
def test_stream_backfill_skips_when_session_closed_with_prior_day_bar(
    valkey_us: redis.Redis,
) -> None:
    prior_day_bar = datetime(2026, 12, 10, 20, 59, tzinfo=UTC)
    store = InMemoryBarsStore(last_bars={"AAPL.US": prior_day_bar})
    rest_client = RecordingRestClient()
    stop = asyncio.Event()
    sock = FakeWebSocket(
        [
            [{"T": "success", "msg": "connected"}],
            [{"T": "success", "msg": "authenticated"}],
            [{"T": "subscription", "trades": ["AAPL"], "bars": ["AAPL"]}],
        ],
        on_empty=stop.set,
    )
    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US"],
        rest_client=rest_client,
        store=store,
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        clock=lambda: datetime(2026, 12, 11, 13, 0, tzinfo=UTC),
        connect=FakeWsConnector([sock]),
        sleep=asyncio.sleep,
        session_open_lookup=lambda _moment: None,
    )
    outcome = asyncio.run(stream.run(stop_event=stop))

    assert outcome == "stopped"
    assert rest_client.calls == []
    assert store.upserted == []


@pytest.mark.redis
def test_stream_clean_eof_keeps_backoff_progression_before_healthy_reset(
    valkey_us: redis.Redis,
) -> None:
    import random

    def _eof_sock() -> FakeWebSocket:
        return FakeWebSocket(
            [
                [{"T": "success", "msg": "connected"}],
                [{"T": "success", "msg": "authenticated"}],
                [{"T": "subscription", "trades": ["AAPL"], "bars": ["AAPL"]}],
            ]
        )

    stop = asyncio.Event()
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        if len(sleeps) >= 2:
            stop.set()

    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US"],
        rest_client=RecordingRestClient(),
        store=InMemoryBarsStore(),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        clock=lambda: datetime(2026, 12, 11, 15, 0, tzinfo=UTC),
        connect=FakeWsConnector([_eof_sock(), _eof_sock()]),
        sleep=fake_sleep,
        rng=random.Random(0),
        options=AlpacaStreamOptions(healthy_reset_s=60.0),
    )
    asyncio.run(stream.run(stop_event=stop))

    assert len(sleeps) == 2
    assert sleeps[1] > sleeps[0]


class _FlakyPipeline:
    def __init__(self, owner: _FlakyValkey, real_pipe: Any) -> None:
        self._owner = owner
        self._pipe = real_pipe
        self.targets: list[str] = []

    def xadd(self, name: str, *args: Any, **kwargs: Any) -> _FlakyPipeline:
        self.targets.append(name)
        self._pipe.xadd(name, *args, **kwargs)
        return self

    def hset(self, name: str, *args: Any, **kwargs: Any) -> _FlakyPipeline:
        self.targets.append(name)
        self._pipe.hset(name, *args, **kwargs)
        return self

    def publish(self, channel: str, *args: Any, **kwargs: Any) -> _FlakyPipeline:
        self.targets.append(channel)
        self._pipe.publish(channel, *args, **kwargs)
        return self

    def execute(self) -> list[Any]:
        return self._owner.execute(self)


class _FlakyValkey:
    """Real Valkey whose first pipeline touching `fail_target` fails like a dropped connection."""

    def __init__(
        self,
        real: redis.Redis,
        *,
        fail_target: str,
        on_success: Callable[[list[str]], None] | None = None,
    ) -> None:
        self._real = real
        self._fail_target = fail_target
        self._on_success = on_success
        self.failures_left = 1

    def pipeline(self, transaction: bool = True) -> _FlakyPipeline:
        return _FlakyPipeline(self, self._real.pipeline(transaction=transaction))

    def execute(self, pipe: _FlakyPipeline) -> list[Any]:
        if self.failures_left > 0 and self._fail_target in pipe.targets:
            self.failures_left -= 1
            pipe._pipe.reset()
            raise redis.exceptions.ConnectionError("Error 10054 while writing to socket.")
        result: list[Any] = pipe._pipe.execute()
        if self._on_success is not None:
            self._on_success(pipe.targets)
        return result


class _BlockingWebSocket(FakeWebSocket):
    """Stays connected (recv blocks) once its frames are delivered, like a quiet live socket."""

    async def recv(self) -> str:
        if self.inbound.empty() and not self._frames:
            await asyncio.Event().wait()
        return await super().recv()


def _handshake(*extra: Any) -> list[Any]:
    return [
        [{"T": "success", "msg": "connected"}],
        [{"T": "success", "msg": "authenticated"}],
        [{"T": "subscription", "trades": ["AAPL"], "bars": ["AAPL"]}],
        *extra,
    ]


@pytest.mark.redis
def test_stream_recovers_after_a_valkey_error_on_bar_publish(
    valkey_us: redis.Redis, caplog: pytest.LogCaptureFixture
) -> None:
    """B1: a non-network error (Valkey reset while publishing a bar) reconnects with backoff."""
    bar_1430 = {"T": "b", "S": "AAPL", "o": 340.0, "h": 341.0, "l": 339.5, "c": 340.5, "v": 100}
    stop = asyncio.Event()
    sock1 = FakeWebSocket(_handshake([{**bar_1430, "t": "2026-12-11T14:30:00Z"}]))
    sock2 = FakeWebSocket(
        _handshake([{**bar_1430, "t": "2026-12-11T14:31:00Z"}]), on_empty=stop.set
    )
    connector = FakeWsConnector([sock1, sock2])
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US"],
        rest_client=RecordingRestClient(),
        store=InMemoryBarsStore(),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=_FlakyValkey(valkey_us, fail_target=BARS_STREAM),  # type: ignore[arg-type]
        clock=lambda: datetime(2026, 12, 11, 14, 32, 10, tzinfo=UTC),
        connect=connector,
        sleep=fake_sleep,
    )
    with caplog.at_level(logging.WARNING):
        outcome = asyncio.run(asyncio.wait_for(stream.run(stop_event=stop), timeout=5))

    assert outcome == "stopped"
    assert len(connector.opened) == 2
    assert len(sleeps) == 1
    published = [json.loads(fields["b"])[0] for _, fields in valkey_us.xrange(BARS_STREAM)]
    assert published == [int(datetime(2026, 12, 11, 14, 31, tzinfo=UTC).timestamp() * 1000)]
    assert "Error 10054" in caplog.text


@pytest.mark.redis
def test_stream_reconnects_when_the_quote_flusher_fails(valkey_us: redis.Redis) -> None:
    """B1: a flusher that dies on a Valkey error ends the connection and is restarted with it."""
    stop = asyncio.Event()
    trade = {"T": "t", "S": "AAPL", "s": 10}
    sock1 = _BlockingWebSocket(_handshake([{**trade, "p": 340.0, "t": "2026-12-11T14:30:01Z"}]))
    sock2 = _BlockingWebSocket(_handshake([{**trade, "p": 341.0, "t": "2026-12-11T14:30:02Z"}]))
    connector = FakeWsConnector([sock1, sock2])

    def stop_after_quote(targets: list[str]) -> None:
        if "q:AAPL.US" in targets:
            stop.set()

    async def fake_sleep(_seconds: float) -> None:
        return None

    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US"],
        rest_client=RecordingRestClient(),
        store=InMemoryBarsStore(),
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=_FlakyValkey(  # type: ignore[arg-type]
            valkey_us, fail_target="q:AAPL.US", on_success=stop_after_quote
        ),
        connect=connector,
        sleep=fake_sleep,
        options=AlpacaStreamOptions(coalesce_interval_ms=20),
    )
    outcome = asyncio.run(asyncio.wait_for(stream.run(stop_event=stop), timeout=5))

    assert outcome == "stopped"
    assert len(connector.opened) == 2
    stored = valkey_us.hget("quote:AAPL.US", "json")
    assert stored is not None
    assert Quote.model_validate_json(stored).px == 34100


@pytest.mark.redis
def test_stream_drops_bars_outside_the_regular_session(valkey_us: redis.Redis) -> None:
    """C-F2 / B2 (R17): an IEX bar outside the session never reaches ohlcv_1m or md:bars:1m."""
    opens_at = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    closes_at = datetime(2026, 12, 11, 21, 0, tzinfo=UTC)

    def session_open_for(moment: datetime) -> datetime | None:
        return opens_at if opens_at <= moment.astimezone(UTC) < closes_at else None

    bar = {"T": "b", "S": "AAPL", "o": 340.0, "h": 341.0, "l": 339.5, "c": 340.5, "v": 100}
    stop = asyncio.Event()
    sock = FakeWebSocket(
        _handshake(
            [{**bar, "t": "2026-12-11T20:59:00Z"}],
            [{**bar, "t": "2026-12-11T21:00:00Z"}],
            [{**bar, "t": "2026-12-11T21:11:00Z"}],
            [{**bar, "t": "2026-12-11T13:59:00Z"}],
        ),
        on_empty=stop.set,
    )
    store = InMemoryBarsStore()
    stream = AlpacaIexStream(
        "PK-TEST",
        "SK-TEST",
        symbols=["AAPL.US"],
        rest_client=RecordingRestClient(),
        store=store,
        freshness=Freshness(valkey_us, session_window=_open_session),
        valkey=valkey_us,
        clock=lambda: datetime(2026, 12, 11, 20, 59, 30, tzinfo=UTC),
        connect=FakeWsConnector([sock]),
        sleep=asyncio.sleep,
        session_open_lookup=session_open_for,
    )
    asyncio.run(stream.run(stop_event=stop))

    in_session_ms = int(datetime(2026, 12, 11, 20, 59, tzinfo=UTC).timestamp() * 1000)
    assert [row.ts for row in store.upserted] == [datetime(2026, 12, 11, 20, 59, tzinfo=UTC)]
    assert [json.loads(f["b"])[0] for _, f in valkey_us.xrange(BARS_STREAM)] == [in_session_ms]
