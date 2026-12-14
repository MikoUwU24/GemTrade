"""Nightly US daily bars, S&P 500 index (`^GSPC`), and previous-session 15m backfill."""

from __future__ import annotations

import asyncio
import logging
import os
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Protocol

import httpx
import psycopg
import redis

from gemtrade_data.adapters.base import SourceAuthError, SourceSymbolError, SourceUnavailable
from gemtrade_data.db.job_runs import JobOutcome, JobStatus
from gemtrade_data.db.repo import upsert_daily_bars
from gemtrade_data.domain import DailyBar
from gemtrade_data.international.alpaca_client import AlpacaBar, AlpacaClient
from gemtrade_data.international.delayed_poller import (
    AlpacaBarClient,
    DelayedUpdatesBus,
    FreshnessTracker,
    backfill_delayed_session,
)
from gemtrade_data.international.freshness import (
    Freshness,
    FreshnessClass,
    MarketStatus,
    SessionWindow,
)
from gemtrade_data.international.symbols import US_MARKET, to_yahoo
from gemtrade_data.international.us_bars_repo import DelayedBarRow, SessionBarSummary, UsBarsRepo
from gemtrade_data.international.yahoo_client import YAHOO_PACE_S, YahooChart
from gemtrade_data.jobs.us_corporate_actions import MissingRuleSetError, ingest_us_corporate_actions

logger = logging.getLogger(__name__)

US_DAILY_JOB_NAME = "sync_us_daily"
YAHOO_DAILY_SOURCE = "yahoo"
US_DAILY_BACKFILL_YEARS = 5
US_DAILY_PACE_S = YAHOO_PACE_S

_LIST_US_DAILY_INSTRUMENTS_SQL = """
SELECT symbol, kind, price_scale, currency
FROM instruments
WHERE market = 'us'
  AND status = 'listed'
  AND kind IN ('stock', 'etf', 'index')
ORDER BY symbol
"""

_LAST_US_BAR_DATES_SQL = """
SELECT o.symbol, max(o.date)
FROM ohlcv_1d o
JOIN instruments i ON i.symbol = o.symbol
WHERE i.market = 'us'
GROUP BY o.symbol
"""

_LAST_CLOSED_US_SESSION_SQL = """
SELECT opens_at, closes_at
FROM trading_calendar
WHERE market = 'us'
  AND is_trading_day
  AND opens_at IS NOT NULL
  AND closes_at IS NOT NULL
  AND closes_at <= %s
ORDER BY closes_at DESC
LIMIT 1
"""


class SyncYahooChartClient(Protocol):
    def chart(
        self,
        symbol: str,
        *,
        interval: str = "1d",
        range_str: str | None = None,
        start: date | datetime | None = None,
        end: date | datetime | None = None,
        events: str | None = None,
        price_scale: int = 2,
    ) -> YahooChart: ...


@dataclass(frozen=True, slots=True)
class UsDailyInstrument:
    """Active US instrument eligible for Yahoo daily bars."""

    symbol: str
    kind: str
    price_scale: int
    currency: str


class _NoopFreshness:
    def mark_success(
        self,
        sym: str,
        cls: FreshnessClass,
        as_of: datetime,
        *,
        at: datetime | None = None,
    ) -> None:
        del sym, cls, as_of, at

    def record_poll_ok(self, sym: str, at: datetime) -> None:
        del sym, at

    def mark_failure(self, sym: str) -> int:
        del sym
        return 0

    def market_status(self, market: str, now: datetime) -> MarketStatus:
        del market, now
        return "closed"


class _NoopDelayedBus:
    def publish_updates(
        self,
        new_bars: Sequence[DelayedBarRow],
        summaries: dict[str, SessionBarSummary],
    ) -> None:
        del new_bars, summaries


class _EnvAlpacaClient:
    """Builds an async AlpacaClient inside the active `asyncio.run` loop per call."""

    def __init__(self, key_id: str, secret: str) -> None:
        self._key_id = key_id
        self._secret = secret

    async def bars(
        self,
        symbols: Sequence[str],
        timeframe: str,
        start: datetime,
        end: datetime,
        feed: str = "sip",
    ) -> dict[str, list[AlpacaBar]]:
        async with httpx.AsyncClient(timeout=30.0) as http:
            return await AlpacaClient(http, self._key_id, self._secret).bars(
                symbols, timeframe, start, end, feed
            )


def build_optional_alpaca_client(
    environ: Mapping[str, str] | None = None,
) -> AlpacaBarClient | None:
    """Return an Alpaca client if `ALPACA_API_KEY` and `ALPACA_API_SECRET` are set, else None."""
    env = os.environ if environ is None else environ
    key_id = env.get("ALPACA_API_KEY", "").strip()
    secret = env.get("ALPACA_API_SECRET", "").strip()
    if not key_id or not secret:
        return None
    return _EnvAlpacaClient(key_id, secret)


def load_us_daily_instruments(
    conn: psycopg.Connection, symbols: Sequence[str] | None = None
) -> list[UsDailyInstrument]:
    """Load listed US equities, ETFs, and indices (`GSPC.US`), optionally filtered."""
    rows = conn.execute(_LIST_US_DAILY_INSTRUMENTS_SQL).fetchall()
    all_instruments = [
        UsDailyInstrument(
            symbol=str(sym),
            kind=str(kind),
            price_scale=int(price_scale),
            currency=str(currency),
        )
        for sym, kind, price_scale, currency in rows
    ]
    if symbols is None:
        return all_instruments
    wanted = {sym.upper() for sym in symbols}
    selected = [inst for inst in all_instruments if inst.symbol in wanted]
    unknown = sorted(wanted - {inst.symbol for inst in selected})
    if unknown:
        raise ValueError(
            f"unknown or unlisted US symbols {unknown}; "
            "run `gemtrade-data seed-international --market us` first"
        )
    return selected


def last_us_bar_dates(conn: psycopg.Connection) -> dict[str, date]:
    """Return the latest stored `ohlcv_1d.date` per US symbol."""
    rows = conn.execute(_LAST_US_BAR_DATES_SQL).fetchall()
    return {str(sym): last_day for sym, last_day in rows}


def last_closed_us_session(conn: psycopg.Connection, now_utc: datetime) -> SessionWindow | None:
    """Return the most recent closed US regular session at or before `now_utc`."""
    row = conn.execute(_LAST_CLOSED_US_SESSION_SQL, (now_utc.astimezone(UTC),)).fetchone()
    if row is None:
        return None
    opens_at, closes_at = row
    return SessionWindow(opens_at=opens_at.astimezone(UTC), closes_at=closes_at.astimezone(UTC))


def _subtract_years(day: date, years: int) -> date:
    try:
        return day.replace(year=day.year - years)
    except ValueError:
        return day.replace(year=day.year - years, day=28)


def _to_daily_bars(
    inst: UsDailyInstrument,
    chart: YahooChart,
    *,
    start_date: date,
) -> list[DailyBar]:
    if chart.currency != inst.currency:
        raise ValueError(
            f"currency mismatch for {inst.symbol}: "
            f"expected {inst.currency!r}, got {chart.currency!r}"
        )
    by_date: dict[date, DailyBar] = {}
    for bar in chart.bars:
        if bar.trading_date < start_date:
            continue
        by_date[bar.trading_date] = DailyBar(
            symbol=inst.symbol,
            date=bar.trading_date,
            open=bar.open,
            high=bar.high,
            low=bar.low,
            close=bar.close,
            volume=bar.volume,
            source=YAHOO_DAILY_SOURCE,
        )
    return [by_date[day] for day in sorted(by_date)]


def _backfill_previous_session(
    conn: psycopg.Connection,
    *,
    now_utc: datetime,
    instruments: Sequence[UsDailyInstrument],
    alpaca_client: AlpacaBarClient | None,
    valkey: redis.Redis | None,
    delayed_bus: DelayedUpdatesBus | None,
) -> tuple[int, str]:
    if alpaca_client is None:
        return 0, "skipped_no_alpaca"
    prev_session = last_closed_us_session(conn, now_utc)
    if prev_session is None:
        logger.warning("US delayed backfill skipped: no closed US session in trading_calendar")
        return 0, "skipped_no_session"
    delayed_symbols = [inst.symbol for inst in instruments if inst.kind != "index"]
    if not delayed_symbols:
        return 0, "skipped_no_equities"

    freshness: FreshnessTracker = (
        Freshness(valkey, conn=conn) if valkey is not None else _NoopFreshness()
    )
    bus: redis.Redis | DelayedUpdatesBus = (
        delayed_bus
        if delayed_bus is not None
        else (valkey if valkey is not None else _NoopDelayedBus())
    )
    try:
        outcome = asyncio.run(
            backfill_delayed_session(
                prev_session,
                now=now_utc,
                client=alpaca_client,
                repo=UsBarsRepo(conn),
                freshness=freshness,
                bus=bus,
                symbols=delayed_symbols,
                market=US_MARKET,
            )
        )
        if not conn.autocommit:
            conn.commit()
    except (
        SourceAuthError,
        SourceUnavailable,
        redis.exceptions.RedisError,
        psycopg.Error,
    ) as exc:
        if not conn.autocommit:
            conn.rollback()
        logger.warning("US previous-session delayed backfill failed: %s", exc)
        return 0, f"failed:{exc}"
    if outcome.status != "success":
        logger.warning(
            "US previous-session delayed backfill finished with status=%s "
            "(ok=%d, failed=%d, bars_written=%d)",
            outcome.status,
            outcome.symbols_ok,
            outcome.symbols_failed,
            outcome.bars_written,
        )
    return outcome.bars_written, outcome.status


def _delayed_backfill_failed(delayed_status: str) -> bool:
    return delayed_status in ("partial", "failed") or delayed_status.startswith("failed:")


def _job_status(
    symbols_ok: int,
    symbols_failed: Sequence[str],
    delayed_status: str,
) -> JobStatus:
    if not symbols_failed:
        return "partial" if _delayed_backfill_failed(delayed_status) else "success"
    return "partial" if symbols_ok > 0 else "failed"


def sync_us_daily(
    conn: psycopg.Connection,
    *,
    yahoo: SyncYahooChartClient,
    now: datetime | None = None,
    symbols: Sequence[str] | None = None,
    pace_s: float = US_DAILY_PACE_S,
    sleep: Callable[[float], None] = time.sleep,
    alpaca_client: AlpacaBarClient | None = None,
    valkey: redis.Redis | None = None,
    delayed_bus: DelayedUpdatesBus | None = None,
) -> JobOutcome:
    """Sync 5y/incremental US daily bars + `GSPC.US` index, then backfill previous session 15m."""
    now_utc = (now or datetime.now(UTC)).astimezone(UTC)
    run_date = now_utc.date()
    instruments = load_us_daily_instruments(conn, symbols)
    if not instruments:
        return JobOutcome(
            rows=0,
            status="success",
            detail={
                "symbols_ok": 0,
                "symbols_failed": [],
                "symbols_empty": [],
                "delayed_bars_written": 0,
                "delayed_status": "skipped_no_instruments",
                "failures": {},
            },
        )

    last_dates = last_us_bar_dates(conn)
    bars_written = 0
    symbols_ok = 0
    symbols_empty: list[str] = []
    symbols_failed: list[str] = []
    failures: dict[str, str] = {}

    for idx, inst in enumerate(instruments):
        if idx > 0 and pace_s > 0:
            sleep(pace_s)
        last_date = last_dates.get(inst.symbol)
        start_date = (
            last_date
            if last_date is not None
            else _subtract_years(run_date, US_DAILY_BACKFILL_YEARS)
        )
        yahoo_sym = to_yahoo(inst.symbol)
        try:
            chart = yahoo.chart(
                yahoo_sym,
                interval="1d",
                start=start_date,
                end=run_date,
                events="div,splits",
                price_scale=inst.price_scale,
            )
            daily_bars = _to_daily_bars(inst, chart, start_date=start_date)
            if not daily_bars:
                logger.warning(
                    "US daily sync returned no bars for %s (%s) from %s; skipping",
                    inst.symbol,
                    yahoo_sym,
                    start_date.isoformat(),
                )
                symbols_empty.append(inst.symbol)
                continue
            with conn.transaction():
                written = upsert_daily_bars(conn, daily_bars)
                if inst.kind != "index":
                    ingest_us_corporate_actions(conn, symbol=inst.symbol, chart=chart)
            if not conn.autocommit:
                conn.commit()
        except (
            SourceUnavailable,
            SourceSymbolError,
            ValueError,
            MissingRuleSetError,
            psycopg.Error,
        ) as exc:
            if not conn.autocommit:
                conn.rollback()
            logger.warning("US daily sync failed for %s (%s): %s", inst.symbol, yahoo_sym, exc)
            symbols_failed.append(inst.symbol)
            failures[inst.symbol] = repr(exc)
            continue
        except BaseException:
            if not conn.autocommit:
                conn.rollback()
            raise
        bars_written += written
        symbols_ok += 1

    delayed_written, delayed_status = _backfill_previous_session(
        conn,
        now_utc=now_utc,
        instruments=instruments,
        alpaca_client=alpaca_client,
        valkey=valkey,
        delayed_bus=delayed_bus,
    )

    return JobOutcome(
        rows=bars_written,
        status=_job_status(symbols_ok, symbols_failed, delayed_status),
        detail={
            "symbols_ok": symbols_ok,
            "symbols_empty": symbols_empty,
            "symbols_failed": symbols_failed,
            "delayed_bars_written": delayed_written,
            "delayed_status": delayed_status,
            "failures": failures,
        },
    )
