"""Aggregate VN30 futures 1m bars into `ohlcv_1d` for MTM and 1D alerts (S7 Ruling 9)."""

import datetime
import logging
from dataclasses import dataclass

import psycopg

from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.db.repo import upsert_daily_bars
from gemtrade_data.domain import DailyBar

logger = logging.getLogger(__name__)

SOURCE_NAME = "ohlcv_1m"
VN_TZ_NAME = "Asia/Ho_Chi_Minh"

_AGGREGATE_FUTURES_SQL = f"""
SELECT m.symbol,
       first(m.open, m.ts) AS open,
       max(m.high) AS high,
       min(m.low) AS low,
       last(m.close, m.ts) AS close,
       sum(m.volume)::bigint AS volume
FROM ohlcv_1m m
JOIN instruments i ON i.symbol = m.symbol
WHERE i.market = 'vn'
  AND i.kind = 'future'
  AND (m.ts AT TIME ZONE '{VN_TZ_NAME}')::date = %(trading_date)s
GROUP BY m.symbol
ORDER BY m.symbol
"""


@dataclass(frozen=True, slots=True)
class FuturesDailyReport:
    contracts: int
    rows: int
    without_bars: list[str]


def _is_trading_day(conn: psycopg.Connection, trading_date: datetime.date) -> bool:
    row = conn.execute(
        "SELECT is_trading_day FROM trading_calendar WHERE market = 'vn' AND date = %s",
        (trading_date,),
    ).fetchone()
    return bool(row[0]) if row is not None else False


def _active_future_symbols(conn: psycopg.Connection) -> list[str]:
    rows = conn.execute(
        "SELECT symbol FROM instruments "
        "WHERE market = 'vn' AND kind = 'future' AND status != 'expired' ORDER BY symbol"
    ).fetchall()
    return [str(row[0]) for row in rows]


def _aggregate_bars(conn: psycopg.Connection, trading_date: datetime.date) -> list[DailyBar]:
    rows = conn.execute(_AGGREGATE_FUTURES_SQL, {"trading_date": trading_date}).fetchall()
    return [
        DailyBar(
            symbol=str(symbol),
            date=trading_date,
            open=int(open_),
            high=int(high),
            low=int(low),
            close=int(close),
            volume=int(volume),
            source=SOURCE_NAME,
        )
        for symbol, open_, high, low, close, volume in rows
    ]


def build_futures_daily_bars(
    conn: psycopg.Connection, *, trading_date: datetime.date
) -> FuturesDailyReport:
    """Aggregate 1m bars on `trading_date` (VN time) for all futures into `ohlcv_1d`."""
    if not _is_trading_day(conn, trading_date):
        return FuturesDailyReport(contracts=0, rows=0, without_bars=[])

    active = _active_future_symbols(conn)
    bars = _aggregate_bars(conn, trading_date)
    bar_symbols = {bar.symbol for bar in bars}
    without_bars = sorted(symbol for symbol in active if symbol not in bar_symbols)
    for symbol in without_bars:
        logger.warning("future %s has no 1m bars on %s; skipped", symbol, trading_date)

    rows = upsert_daily_bars(conn, bars)
    contracts = len(set(active) | bar_symbols)
    return FuturesDailyReport(contracts=contracts, rows=rows, without_bars=without_bars)


def to_outcome(report: FuturesDailyReport) -> JobOutcome:
    return JobOutcome(
        rows=report.rows,
        status="success",
        detail={
            "contracts": report.contracts,
            "without_bars": report.without_bars,
        },
    )
