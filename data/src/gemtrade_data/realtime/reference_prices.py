import datetime
from collections.abc import Mapping
from dataclasses import dataclass

import psycopg

from gemtrade_data.realtime.price_band import price_band
from gemtrade_data.realtime.quote_book import NO_LIMITS, PriceLimits

_REFERENCE_SQL = """
SELECT DISTINCT ON (symbol) symbol, close
FROM ohlcv_1d
JOIN instruments USING (symbol)
WHERE market = 'vn' AND date < %s
ORDER BY symbol, date DESC
"""

_SEEDED_SQL = """
SELECT symbol, ref, ceil, floor FROM reference_prices
JOIN instruments USING (symbol)
WHERE market = 'vn' AND trading_date = %s
"""


@dataclass(frozen=True, slots=True)
class InstrumentMeta:
    symbol: str
    kind: str
    exchange: str
    price_scale: int
    status: str = "listed"


def load_instruments(conn: psycopg.Connection) -> dict[str, InstrumentMeta]:
    rows = conn.execute(
        "SELECT symbol, kind, exchange, price_scale, status FROM instruments WHERE market = 'vn'"
    ).fetchall()
    return {row[0]: InstrumentMeta(row[0], row[1], row[2], int(row[3]), row[4]) for row in rows}


def load_reference_prices(conn: psycopg.Connection, trading_date: datetime.date) -> dict[str, int]:
    """Last `ohlcv_1d.close` before `trading_date`, already scaled like the ticks (ADR-14)."""
    rows = conn.execute(_REFERENCE_SQL, (trading_date,)).fetchall()
    return {row[0]: int(row[1]) for row in rows}


def build_price_limits(
    instruments: Mapping[str, InstrumentMeta], refs: Mapping[str, int]
) -> dict[str, PriceLimits]:
    limits: dict[str, PriceLimits] = {}
    for symbol, meta in instruments.items():
        ref = refs.get(symbol, 0)
        if ref == 0:
            limits[symbol] = NO_LIMITS
            continue
        ceil, floor = price_band(ref, meta.kind, meta.exchange)
        limits[symbol] = PriceLimits(ref=ref, ceil=ceil, floor=floor)
    return limits


def load_seeded_limits(
    conn: psycopg.Connection, trading_date: datetime.date
) -> dict[str, PriceLimits]:
    """ref/ceil/floor that seed-reference stored for `trading_date` (DNSE security_definition)."""
    rows = conn.execute(_SEEDED_SQL, (trading_date,)).fetchall()
    return {
        row[0]: PriceLimits(ref=int(row[1]), ceil=int(row[2]), floor=int(row[3])) for row in rows
    }


def load_price_limits(
    conn: psycopg.Connection,
    instruments: Mapping[str, InstrumentMeta],
    trading_date: datetime.date,
) -> dict[str, PriceLimits]:
    """The exchange's own limits where seed-reference stored them (CW bands follow the
    underlying, futures have no daily bars), else yesterday's close with the flat band."""
    fallback = build_price_limits(instruments, load_reference_prices(conn, trading_date))
    seeded = load_seeded_limits(conn, trading_date)
    return {**fallback, **{sym: limits for sym, limits in seeded.items() if sym in instruments}}
