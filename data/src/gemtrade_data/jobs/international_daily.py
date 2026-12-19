"""Nightly daily bars, benchmark index and Yahoo events for XETRA, LSE, Paris and TSE (BR-194).

The US keeps `jobs/us_daily.py` (it also backfills Alpaca 15-minute bars); EU/JP intraday bars
come from the Yahoo delayed poller, so this job only syncs `ohlcv_1d` and `corporate_actions`.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime

import psycopg

from gemtrade_data.adapters.base import SourceSymbolError, SourceUnavailable
from gemtrade_data.db.job_runs import JobOutcome, JobStatus
from gemtrade_data.db.repo import upsert_daily_bars
from gemtrade_data.domain import DailyBar
from gemtrade_data.international.markets import EU_JP_MARKETS, INTERNATIONAL_MARKETS
from gemtrade_data.international.symbols import to_yahoo_eu_jp
from gemtrade_data.international.yahoo_client import YAHOO_PACE_S, YahooChart
from gemtrade_data.jobs.us_corporate_actions import (
    MissingRuleSetError,
    ingest_market_corporate_actions,
)
from gemtrade_data.jobs.us_daily import SyncYahooChartClient

logger = logging.getLogger(__name__)

YAHOO_DAILY_SOURCE = "yahoo"
DAILY_BACKFILL_YEARS = 5
EU_MARKETS: tuple[str, ...] = ("xetra", "lse", "paris")
TSE_MARKETS: tuple[str, ...] = ("tse",)
_PENCE_CURRENCY = "GBp"


def international_daily_job_name(market: str) -> str:
    """`job_runs.job` of one market's nightly sync, e.g. `sync_xetra_daily`."""
    return f"sync_{market}_daily"


_LIST_INSTRUMENTS_SQL = """
SELECT symbol, kind, price_scale
FROM instruments
WHERE market = %s
  AND status = 'listed'
  AND kind IN ('stock', 'etf', 'index')
ORDER BY symbol
"""

_LAST_BAR_DATES_SQL = """
SELECT o.symbol, max(o.date)
FROM ohlcv_1d o
JOIN instruments i ON i.symbol = o.symbol
WHERE i.market = %s
GROUP BY o.symbol
"""


@dataclass(frozen=True, slots=True)
class DailyInstrument:
    """Listed EU/JP instrument eligible for Yahoo daily bars."""

    symbol: str
    kind: str
    price_scale: int


def load_daily_instruments(
    conn: psycopg.Connection, market: str, symbols: Sequence[str] | None = None
) -> list[DailyInstrument]:
    """Listed stocks, ETFs and the benchmark index of `market`, optionally filtered."""
    rows = conn.execute(_LIST_INSTRUMENTS_SQL, (market,)).fetchall()
    instruments = [
        DailyInstrument(symbol=str(sym), kind=str(kind), price_scale=int(scale))
        for sym, kind, scale in rows
    ]
    if symbols is None:
        return instruments
    wanted = {sym.upper() for sym in symbols}
    selected = [inst for inst in instruments if inst.symbol in wanted]
    unknown = sorted(wanted - {inst.symbol for inst in selected})
    if unknown:
        raise ValueError(
            f"unknown or unlisted {market} symbols {unknown}; "
            f"run `gemtrade-data seed-international --market {market}` first"
        )
    return selected


def _last_bar_dates(conn: psycopg.Connection, market: str) -> dict[str, date]:
    rows = conn.execute(_LAST_BAR_DATES_SQL, (market,)).fetchall()
    return {str(sym): last_day for sym, last_day in rows}


def _subtract_years(day: date, years: int) -> date:
    try:
        return day.replace(year=day.year - years)
    except ValueError:
        return day.replace(year=day.year - years, day=28)


def _to_daily_bars(inst: DailyInstrument, chart: YahooChart, *, start_date: date) -> list[DailyBar]:
    by_date = {
        bar.trading_date: DailyBar(
            symbol=inst.symbol,
            date=bar.trading_date,
            open=bar.open,
            high=bar.high,
            low=bar.low,
            close=bar.close,
            volume=bar.volume,
            source=YAHOO_DAILY_SOURCE,
        )
        for bar in chart.bars
        if bar.trading_date >= start_date
    }
    return [by_date[day] for day in sorted(by_date)]


@dataclass(slots=True)
class _Tally:
    bars_written: int = 0
    symbols_ok: int = 0
    symbols_empty: list[str] = field(default_factory=list)
    symbols_failed: list[str] = field(default_factory=list)
    failures: dict[str, str] = field(default_factory=dict)


def _check_stock_currency(market: str, symbol: str, chart_currency: str | None) -> None:
    """LSE prices are hundredths of a penny, so a pound-quoted `.L` chart would be off by 100 (D3).

    Index charts are points, not money, so their currency is not checked.
    """
    expected = _PENCE_CURRENCY if market == "lse" else INTERNATIONAL_MARKETS[market].currency
    if chart_currency != expected:
        raise ValueError(f"Yahoo quoted {symbol} in {chart_currency!r}, expected {expected}")


def _sync_one(
    conn: psycopg.Connection,
    *,
    market: str,
    inst: DailyInstrument,
    chart: YahooChart,
    start_date: date,
) -> int | None:
    """Writes one symbol's bars (and stock events) in one transaction; None when Yahoo had none."""
    if inst.kind != "index":
        _check_stock_currency(market, inst.symbol, chart.currency)
    daily_bars = _to_daily_bars(inst, chart, start_date=start_date)
    if not daily_bars:
        return None
    with conn.transaction():
        written = upsert_daily_bars(conn, daily_bars)
        if inst.kind != "index":
            ingest_market_corporate_actions(conn, market=market, symbol=inst.symbol, chart=chart)
    if not conn.autocommit:
        conn.commit()
    return written


def sync_international_daily(
    conn: psycopg.Connection,
    *,
    market: str,
    yahoo: SyncYahooChartClient,
    now: datetime | None = None,
    symbols: Sequence[str] | None = None,
    pace_s: float = YAHOO_PACE_S,
    sleep: Callable[[float], None] = time.sleep,
) -> JobOutcome:
    """First run loads 5 years per symbol; later runs restart from each symbol's last stored day."""
    if market not in EU_JP_MARKETS:
        raise ValueError(f"unsupported market {market!r}; expected one of {EU_JP_MARKETS}")
    run_date = (now or datetime.now(UTC)).astimezone(UTC).date()
    instruments = load_daily_instruments(conn, market, symbols)
    last_dates = _last_bar_dates(conn, market)
    tally = _Tally()
    for idx, inst in enumerate(instruments):
        if idx > 0 and pace_s > 0:
            sleep(pace_s)
        last_date = last_dates.get(inst.symbol)
        start_date = last_date or _subtract_years(run_date, DAILY_BACKFILL_YEARS)
        yahoo_sym = to_yahoo_eu_jp(inst.symbol)
        try:
            chart = yahoo.chart(
                yahoo_sym,
                interval="1d",
                start=start_date,
                end=run_date,
                events="div,splits",
                price_scale=inst.price_scale,
            )
            written = _sync_one(conn, market=market, inst=inst, chart=chart, start_date=start_date)
        except (
            SourceUnavailable,
            SourceSymbolError,
            ValueError,
            MissingRuleSetError,
            psycopg.Error,
        ) as exc:
            if not conn.autocommit:
                conn.rollback()
            logger.warning(
                "%s daily sync failed for %s (%s): %s", market, inst.symbol, yahoo_sym, exc
            )
            tally.symbols_failed.append(inst.symbol)
            tally.failures[inst.symbol] = repr(exc)
            continue
        if written is None:
            logger.warning(
                "%s daily sync returned no bars for %s from %s; skipping",
                market,
                inst.symbol,
                start_date.isoformat(),
            )
            tally.symbols_empty.append(inst.symbol)
            continue
        tally.bars_written += written
        tally.symbols_ok += 1
    return _outcome(tally)


def _outcome(tally: _Tally) -> JobOutcome:
    status: JobStatus
    if not tally.symbols_failed:
        status = "success"
    else:
        status = "partial" if tally.symbols_ok > 0 else "failed"
    return JobOutcome(
        rows=tally.bars_written,
        status=status,
        detail={
            "symbols_ok": tally.symbols_ok,
            "symbols_empty": tally.symbols_empty,
            "symbols_failed": tally.symbols_failed,
            "failures": tally.failures,
        },
    )
