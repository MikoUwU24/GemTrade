"""Nightly refresh against DNSE, which only serves back-adjusted daily history.

DNSE is deterministic, so any exact change in an already-stored close means DNSE has
re-adjusted the symbol for a corporate action: the event is recorded and the symbol's
whole history is refetched. The run date's own bar, fetched after the close, is the real
traded price and is kept once in ``ohlcv_1d_raw``. Before the close the run date's bar is
still forming, so such a run fetches and stores nothing past the previous day.
"""

import logging
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from datetime import time as clock_time
from decimal import Decimal
from typing import Literal

import psycopg

from gemtrade_data.adapters.base import HistoricalSource, RawRecord, SourceAuthError
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.db.repo import (
    insert_adjustment_event,
    insert_raw_bars,
    last_bar_dates,
    load_closes,
)
from gemtrade_data.domain import AdjustmentEvent, DailyBar, InstrumentInfo, QualityIssue
from gemtrade_data.jobs.ingest_daily import (
    VN_TIMEZONE,
    StoredBars,
    StoreRequest,
    SymbolSinks,
    fetch_with_retry,
    store_symbol,
)

HISTORY_START = date(2012, 1, 1)
REFRESH_LOOKBACK_DAYS = 10
RAW_CAPTURE_AFTER = clock_time(15, 30)
logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class Adjustment:
    ref_date: date
    old_close: int
    new_close: int
    factor: Decimal


@dataclass(slots=True)
class RefreshReport:
    symbols_ok: int = 0
    symbols_failed: list[str] = field(default_factory=list)
    symbols_empty: list[str] = field(default_factory=list)
    bars_written: int = 0
    raw_captured: int = 0
    adjusted: list[str] = field(default_factory=list)
    issues: list[QualityIssue] = field(default_factory=list)
    failures: dict[str, str] = field(default_factory=dict)


class FullRefetchError(RuntimeError):
    """An adjustment was detected but the full-history refetch returned nothing."""


Fetch = Callable[[str, date, date], list[RawRecord] | None]


@dataclass(frozen=True, slots=True)
class RefreshRun:
    sinks: SymbolSinks
    fetch: Fetch
    run_id: str
    run_date: date
    capture_raw: bool
    # Last date fetched and stored: the run date once it has closed, else the day before.
    fetch_end: date


@dataclass(frozen=True, slots=True)
class SymbolOutcome:
    status: Literal["ok", "empty", "failed"]
    written: int = 0
    raw_captured: int = 0
    adjusted: bool = False
    issues: tuple[QualityIssue, ...] = ()


def find_adjustment(
    stored: Mapping[date, int], fetched: Sequence[DailyBar], run_date: date
) -> Adjustment | None:
    """Compare closes on days before ``run_date`` present on both sides; exact equality only.

    The run date's bar is still forming (or just closed at the real price), so it never
    signals an adjustment. Days missing from either side are ignored.
    """
    changed = [
        bar
        for bar in fetched
        if bar.date < run_date and bar.date in stored and stored[bar.date] != bar.close
    ]
    if not changed:
        return None
    latest = max(changed, key=lambda bar: bar.date)
    old_close = stored[latest.date]
    return Adjustment(
        ref_date=latest.date,
        old_close=old_close,
        new_close=latest.close,
        factor=Decimal(latest.close) / Decimal(old_close),
    )


def _paced_fetch(
    source: HistoricalSource,
    *,
    delay_sec: float,
    max_retries: int,
    sleep: Callable[[float], None],
) -> Fetch:
    """Fetch with retries, pausing ``delay_sec`` before every request but the first."""
    fetched_once = False

    def fetch(symbol: str, start: date, end: date) -> list[RawRecord] | None:
        nonlocal fetched_once
        if fetched_once:
            sleep(delay_sec)
        fetched_once = True
        return fetch_with_retry(
            source,
            symbol,
            start,
            end,
            max_retries=max_retries,
            delay_sec=delay_sec,
            sleep=sleep,
        )

    return fetch


def _capture_raw(run: RefreshRun, stored: StoredBars) -> int:
    if not run.capture_raw:
        return 0
    todays_bars = [bar for bar in stored.bars if bar.date == run.run_date]
    return insert_raw_bars(run.sinks.conn, todays_bars)


def _stored_outcome(run: RefreshRun, stored: StoredBars) -> SymbolOutcome:
    return SymbolOutcome(
        status="ok",
        written=stored.written,
        raw_captured=_capture_raw(run, stored),
        issues=tuple(stored.issues),
    )


def _full_history_request(
    run: RefreshRun, instrument: InstrumentInfo, records: list[RawRecord]
) -> StoreRequest:
    return StoreRequest(
        instrument=instrument,
        records=records,
        window=(HISTORY_START, run.fetch_end),
        run_date=run.run_date,
        bronze_key=f"{run.run_id}-{instrument.symbol}-full",
    )


def _load_new_symbol(run: RefreshRun, instrument: InstrumentInfo) -> SymbolOutcome:
    records = run.fetch(instrument.symbol, HISTORY_START, run.fetch_end)
    if records is None:
        return SymbolOutcome(status="failed")
    if not records:
        return SymbolOutcome(status="empty")
    return _stored_outcome(
        run, store_symbol(run.sinks, _full_history_request(run, instrument, records))
    )


def _reload_adjusted_symbol(run: RefreshRun, instrument: InstrumentInfo) -> SymbolOutcome:
    records = run.fetch(instrument.symbol, HISTORY_START, run.fetch_end)
    if not records:
        # Raising rolls back the event and the window upsert, so the next run re-detects it.
        raise FullRefetchError(
            f"{instrument.symbol}: adjustment detected but the full-history refetch "
            "returned no data; the next refresh-daily run will retry"
        )
    stored = store_symbol(run.sinks, _full_history_request(run, instrument, records))
    return replace(_stored_outcome(run, stored), adjusted=True)


def _refresh_known_symbol(
    run: RefreshRun, instrument: InstrumentInfo, last_date: date
) -> SymbolOutcome:
    symbol = instrument.symbol
    window_start = last_date - timedelta(days=REFRESH_LOOKBACK_DAYS)
    records = run.fetch(symbol, window_start, run.fetch_end)
    if records is None:
        return SymbolOutcome(status="failed")
    if not records:
        return SymbolOutcome(status="empty")

    stored_closes = load_closes(run.sinks.conn, symbol, window_start, run.fetch_end)
    window_request = StoreRequest(
        instrument=instrument,
        records=records,
        window=(window_start, run.fetch_end),
        run_date=run.run_date,
        bronze_key=f"{run.run_id}-{symbol}",
    )
    window = store_symbol(run.sinks, window_request)
    adjustment = find_adjustment(stored_closes, window.bars, run.run_date)
    if adjustment is None:
        return _stored_outcome(run, window)

    logger.info("adjustment detected for %s at %s", symbol, adjustment.ref_date)
    insert_adjustment_event(
        run.sinks.conn,
        AdjustmentEvent(
            symbol=symbol,
            detected_on=run.run_date,
            ref_date=adjustment.ref_date,
            old_close=adjustment.old_close,
            new_close=adjustment.new_close,
            factor=adjustment.factor,
            source=run.sinks.source.name,
        ),
    )
    return _reload_adjusted_symbol(run, instrument)


def _add_outcome(report: RefreshReport, symbol: str, outcome: SymbolOutcome) -> None:
    if outcome.status == "failed":
        report.symbols_failed.append(symbol)
        return
    if outcome.status == "empty":
        report.symbols_empty.append(symbol)
        return
    report.symbols_ok += 1
    report.bars_written += outcome.written
    report.raw_captured += outcome.raw_captured
    report.issues.extend(outcome.issues)
    if outcome.adjusted:
        report.adjusted.append(symbol)


def refresh_daily(
    conn: psycopg.Connection,
    source: HistoricalSource,
    bronze: BronzeWriter,
    instruments: Sequence[InstrumentInfo],
    *,
    run_id: str,
    now: Callable[[], datetime],
    delay_sec: float = 0.0,
    max_retries: int = 3,
    sleep: Callable[[float], None] = time.sleep,
) -> RefreshReport:
    started = now().astimezone(VN_TIMEZONE)
    run_date = started.date()
    after_close = started.time() >= RAW_CAPTURE_AFTER
    run = RefreshRun(
        sinks=SymbolSinks(conn, source, bronze),
        fetch=_paced_fetch(source, delay_sec=delay_sec, max_retries=max_retries, sleep=sleep),
        run_id=run_id,
        run_date=run_date,
        capture_raw=after_close,
        fetch_end=run_date if after_close else run_date - timedelta(days=1),
    )
    last_dates = last_bar_dates(conn)
    report = RefreshReport()

    for instrument in instruments:
        symbol = instrument.symbol
        last_date = last_dates.get(symbol)
        try:
            if last_date is None:
                outcome = _load_new_symbol(run, instrument)
            else:
                outcome = _refresh_known_symbol(run, instrument, last_date)
            conn.commit()
        except SourceAuthError:
            raise
        except Exception as exc:
            conn.rollback()
            logger.exception("refresh failed for %s", symbol)
            report.symbols_failed.append(symbol)
            report.failures[symbol] = repr(exc)
            continue
        _add_outcome(report, symbol, outcome)
    return report
