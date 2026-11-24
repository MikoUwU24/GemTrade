"""Live DNSE checks. Run with infra/.env loaded: `uv run pytest -m live tests/live`.

The handshake test runs at any time. The mapping test runs only inside continuous matching
(decided by the wall clock, see `live_checks.trading_window_skip_reason`) and then *requires*
HOSE to report CONT: a skip there would hide a broken session mapping.
"""

import asyncio
import contextlib
import datetime
import os
from collections.abc import Sequence
from dataclasses import dataclass

import psycopg
import pytest
import redis
from live_checks import (
    ReceivedTick,
    lag_violations,
    side_coverage,
    trading_window_skip_reason,
    volume_mismatches,
)

from gemtrade_data.adapters.dnse_source import VOLUME_UNIT, build_dnse_client
from gemtrade_data.config import Settings
from gemtrade_data.contracts._generated import Phase, SessionEvent, Tick
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.marketdata.clock import VIETNAM_TZ, LiveClock
from gemtrade_data.realtime.dnse_sessions import DnseSessionSnapshot
from gemtrade_data.realtime.dnse_stream import build_dnse_stream_source
from gemtrade_data.realtime.dnse_trades import DnseTradeHistory
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.price_band import price_band
from gemtrade_data.realtime.reference_prices import InstrumentMeta, load_instruments
from gemtrade_data.realtime.session_hours import always_in_session
from gemtrade_data.realtime.sources import DISCONNECTED, SourceItem
from gemtrade_data.realtime.stream_entries import parse_tick, stream_id_key

LISTEN_SECONDS = float(os.environ.get("DNSE_LIVE_SECONDS", "60"))
HANDSHAKE_INSTRUMENTS = {
    "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
    "HPG": InstrumentMeta("HPG", "stock", "HOSE", 0),
    "VNINDEX": InstrumentMeta("VNINDEX", "index", "INDEX", 2),
    "VN30": InstrumentMeta("VN30", "index", "INDEX", 2),
}
STOCKS = ("FPT", "HPG")
INDICES = ("VNINDEX", "VN30")
FUTURE_ALIAS = "VN30F1M"
CW_COUNT = 3
CW_UNDERLYINGS = ("CFPT", "CHPG", "CMWG", "CVHM", "CSTB")
STOCK_DEVIATION_PCT = 15
INDEX_DEVIATION_PCT = 10
PERCENT = 100
MAX_LAG_MS = 60_000
MAPPING_SKIPS = ("ignored_session_event", "unknown_session_group", "unknown_symbol")

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(not os.environ.get("DNSE_API_KEY"), reason="DNSE_API_KEY not set"),
]


def test_live_stream_authenticates_and_stays_connected() -> None:
    """Asserts the handshake only: outside trading hours the stream carries no data."""
    settings = Settings.from_env({"DATABASE_URL": "postgres://unused", **os.environ})
    source = build_dnse_stream_source(
        settings,
        list(HANDSHAKE_INSTRUMENTS),
        instruments=HANDSHAKE_INSTRUMENTS,
        history=DnseTradeHistory(build_dnse_client(settings)),
        clock=LiveClock(),
    )
    items: list[SourceItem] = []

    async def listen() -> None:
        stream = source.stream()
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(LISTEN_SECONDS):
                async for item in stream:
                    items.append(item)
        await stream.aclose()  # type: ignore[attr-defined]

    asyncio.run(listen())
    ticks = [item for item in items if isinstance(item, Tick)]
    sessions = [item for item in items if isinstance(item, SessionEvent)]
    print(
        f"{datetime.datetime.now(datetime.UTC):%H:%M:%S}Z ticks={len(ticks)} "
        f"sessions={len(sessions)} skipped={source.skipped} sample={ticks[:3]}"
    )
    assert source.authenticated_connections >= 1
    assert DISCONNECTED not in items


@dataclass(frozen=True)
class Universe:
    instruments: dict[str, InstrumentMeta]
    future: str
    warrants: list[str]
    # symbol -> (low, high) a sane price must fall in, scaled like the ticks.
    bounds: dict[str, tuple[int, int]]

    @property
    def symbols(self) -> list[str]:
        return [*STOCKS, *INDICES, self.future, *self.warrants]


def _hose_phase(settings: Settings) -> SessionEvent:
    snapshot = DnseSessionSnapshot(build_dnse_client(settings), clock=LiveClock())
    hose = [event for event in snapshot.current_sessions() if event.market == "HOSE"]
    # No HOSE phase means session seeding is broken (endpoint, shape or mapping): fail loudly.
    assert hose, "DNSE /market/trading-session gave no HOSE phase; session seeding is broken"
    return hose[0]


def _last_close(conn: psycopg.Connection, symbol: str, today: datetime.date) -> int:
    row = conn.execute(
        "SELECT close FROM ohlcv_1d WHERE symbol = %s AND date < %s ORDER BY date DESC LIMIT 1",
        (symbol, today),
    ).fetchone()
    assert row is not None, f"no ohlcv_1d close for {symbol} before {today}; run refresh-daily"
    return int(row[0])


def _reference_band(
    conn: psycopg.Connection, symbol: str, today: datetime.date
) -> tuple[int, int] | None:
    """(floor, ceil) from today's `reference_prices` row (seed-reference)."""
    try:
        row = conn.execute(
            "SELECT floor, ceil FROM reference_prices WHERE symbol = %s AND trading_date = %s",
            (symbol, today),
        ).fetchone()
    except psycopg.errors.UndefinedTable:
        conn.rollback()
        return None
    return None if row is None else (int(row[0]), int(row[1]))


def _around(close: int, pct: int) -> tuple[int, int]:
    return (close * (PERCENT - pct) // PERCENT, close * (PERCENT + pct) // PERCENT)


def _load_universe(settings: Settings, today: datetime.date) -> Universe:
    with psycopg.connect(settings.database_url, connect_timeout=5) as conn:
        instruments = load_instruments(conn)
        row = conn.execute(
            "SELECT symbol FROM continuous_futures WHERE alias = %s", (FUTURE_ALIAS,)
        ).fetchone()
        assert row is not None, f"{FUTURE_ALIAS} does not resolve; run seed-derivatives"
        future = str(row[0])
        candidates = conn.execute(
            "SELECT symbol FROM instruments WHERE kind = 'cw' AND status = 'listed' "
            "AND left(symbol, 4) = ANY(%s) ORDER BY symbol",
            (list(CW_UNDERLYINGS),),
        ).fetchall()
        warrants = [
            str(candidate[0])
            for candidate in candidates
            if _reference_band(conn, str(candidate[0]), today) is not None
        ][:CW_COUNT]
        assert warrants, f"no listed CW with a reference_prices row for {today}; run seed-reference"
        bounds = {
            sym: _around(_last_close(conn, sym, today), STOCK_DEVIATION_PCT) for sym in STOCKS
        }
        bounds.update(
            {sym: _around(_last_close(conn, sym, today), INDEX_DEVIATION_PCT) for sym in INDICES}
        )
        for sym in (future, *warrants):
            band = _reference_band(conn, sym, today)
            if band is None:
                meta = instruments[sym]
                ceil, floor = price_band(_last_close(conn, sym, today), meta.kind, meta.exchange)
                band = (floor, ceil)
            bounds[sym] = band
    return Universe(instruments, future, warrants, bounds)


def _ingest(settings: Settings, universe: Universe, valkey: redis.Redis) -> dict[str, int]:
    clock = LiveClock()
    source = build_dnse_stream_source(
        settings,
        universe.symbols,
        instruments=universe.instruments,
        history=DnseTradeHistory(build_dnse_client(settings)),
        clock=clock,
    )

    async def ingest() -> None:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(
                run_ingestor(
                    [source],
                    FailoverController(source.name, None),
                    TickBus(valkey),
                    clock,
                    session=always_in_session,
                ),
                timeout=LISTEN_SECONDS,
            )

    asyncio.run(ingest())
    return source.skipped


def _received(valkey: redis.Redis) -> list[ReceivedTick]:
    # The entry id's millisecond part is when the ingestor published it: arrival time.
    return [
        ReceivedTick(parse_tick(fields), stream_id_key(entry_id)[0])
        for entry_id, fields in valkey.xrange("md:ticks")
    ]


def _price_problems(ticks: Sequence[Tick], bounds: dict[str, tuple[int, int]]) -> list[str]:
    problems = []
    for tick in ticks:
        low, high = bounds.get(tick.sym, (0, 0))
        if tick.sym in bounds and not low <= tick.px <= high:
            problems.append(f"{tick.sym} px={tick.px} outside [{low}, {high}]")
    return problems


@pytest.mark.redis
def test_live_stream_maps_continuous_matching_correctly(valkey: redis.Redis) -> None:
    """Catches wrong discriminators, field names, units, scales and time zones on real data."""
    now = datetime.datetime.now(datetime.UTC)
    reason = trading_window_skip_reason(now)
    if reason is not None:
        pytest.skip(reason)
    settings = Settings.from_env(os.environ)
    hose = _hose_phase(settings)
    today = LiveClock().trading_date()
    last_event_day = datetime.datetime.fromtimestamp(hose.ts / 1000, VIETNAM_TZ).date()
    if last_event_day < today:
        pytest.skip(
            f"HOSE has no session event today (last one {last_event_day}): not a trading day"
        )
    assert hose.phase is Phase.CONT, (
        f"wall clock says continuous matching but DNSE reports HOSE {hose.phase.value} "
        f"(event ts {hose.ts}); the session mapping or the trading day is wrong"
    )
    universe = _load_universe(settings, today)
    skipped = _ingest(settings, universe, valkey)
    received = _received(valkey)
    ticks = [row.tick for row in received]
    by_symbol = {sym: [tick for tick in ticks if tick.sym == sym] for sym in universe.symbols}
    counts = {sym: len(rows) for sym, rows in by_symbol.items()}
    print(f"md:ticks={len(ticks)} per symbol={counts} skipped={skipped} sample={ticks[:3]}")

    for sym in (*STOCKS[:1], *INDICES, universe.future):
        assert by_symbol[sym], f"no {sym} tick in {LISTEN_SECONDS:.0f}s of CONT ({counts})"
    assert _price_problems(ticks, universe.bounds) == []
    units = {
        sym: VOLUME_UNIT[meta.kind]  # type: ignore[index]  # kinds come from the CHECK constraint
        for sym, meta in universe.instruments.items()
        if sym in universe.symbols and meta.kind != "index"
    }
    assert volume_mismatches(ticks, units) == []
    assert lag_violations(received, MAX_LAG_MS) == []
    stock_trades = [tick for tick in ticks if tick.sym in STOCKS]
    assert side_coverage(stock_trades) == set(), "a 60 s CONT window should show buys and sells"
    mapping_skips = {key: skipped[key] for key in MAPPING_SKIPS if skipped.get(key)}
    assert mapping_skips == {}, f"mapping skipped subscribed data: {skipped}"
    suspicious = [key for key in skipped if key.startswith(("unhandled_type", "bad_"))]
    assert suspicious == [], f"mapping skipped stream data: {skipped}"
