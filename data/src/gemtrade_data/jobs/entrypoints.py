"""Job bodies shared by the CLI and Dagster; callers wrap them in `run_job`."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime

import psycopg

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.alerts.store import PgAlertStore
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.config import Settings
from gemtrade_data.db.job_runs import JobOutcome, JobStatus
from gemtrade_data.db.repo import list_instruments, upsert_instruments
from gemtrade_data.domain import Exchange, InstrumentInfo, InstrumentKind
from gemtrade_data.jobs.alerts_daily import (
    alerts_to_outcome,
    evaluate_daily_alerts,
    housekeeping_to_outcome,
    run_alert_housekeeping,
)
from gemtrade_data.jobs.calendar import build_calendar
from gemtrade_data.jobs.futures_daily_bars import (
    build_futures_daily_bars,
)
from gemtrade_data.jobs.futures_daily_bars import (
    to_outcome as futures_daily_to_outcome,
)
from gemtrade_data.jobs.indicators_daily import compute_indicators_daily, to_outcome
from gemtrade_data.jobs.ingest_daily import IngestReport
from gemtrade_data.jobs.refresh_daily import RefreshReport, refresh_daily

# CW and futures have no daily history source here; their catalog comes from seed-derivatives.
DAILY_HISTORY_KINDS: tuple[InstrumentKind, ...] = ("stock", "etf", "index")
NO_INSTRUMENTS_MESSAGE = (
    "no instruments selected; run `gemtrade-data seed-instruments` first "
    "(or check --exchanges / --symbols)"
)


@dataclass(frozen=True, slots=True)
class QualityCounts:
    ohlc_order: int
    non_positive: int
    negative_volume: int
    bars_on_non_trading_days: int


def select_instruments(
    all_instruments: list[InstrumentInfo], symbols: Sequence[str] | None
) -> list[InstrumentInfo]:
    if symbols is None:
        return all_instruments
    wanted = set(symbols)
    selected = [instrument for instrument in all_instruments if instrument.symbol in wanted]
    unknown = wanted - {instrument.symbol for instrument in selected}
    if unknown:
        raise ValueError(
            f"unknown symbols {sorted(unknown)}; run `gemtrade-data seed-instruments` first"
        )
    return selected


def reject_symbols_without_daily_history(conn: psycopg.Connection, symbols: Sequence[str]) -> None:
    other_kinds: tuple[InstrumentKind, ...] = ("cw", "future")
    without_history = sorted(
        {i.symbol for i in list_instruments(conn, None, other_kinds)} & set(symbols)
    )
    if without_history:
        raise ValueError(
            f"{without_history} are covered warrants or futures, which have no daily history; "
            "drop them from --symbols"
        )


def load_selected_instruments(
    conn: psycopg.Connection,
    symbols: Sequence[str] | None,
    exchanges: Sequence[Exchange] | None = None,
) -> list[InstrumentInfo]:
    if symbols is not None:
        reject_symbols_without_daily_history(conn, symbols)
    instruments = select_instruments(
        list_instruments(conn, exchanges, DAILY_HISTORY_KINDS), symbols
    )
    if not instruments:
        raise ValueError(NO_INSTRUMENTS_MESSAGE)
    return instruments


def report_status(report: IngestReport | RefreshReport) -> JobStatus:
    if not report.symbols_failed:
        return "success"
    return "partial" if report.symbols_ok else "failed"


def seed_instruments(conn: psycopg.Connection, source: HistoricalSource) -> JobOutcome:
    return JobOutcome(upsert_instruments(conn, source.list_instruments()), "success", {})


def run_refresh(
    conn: psycopg.Connection,
    source: HistoricalSource,
    settings: Settings,
    *,
    run_id: str,
    now: Callable[[], datetime],
    symbols: Sequence[str] | None = None,
    exchanges: Sequence[Exchange] | None = None,
) -> RefreshReport:
    return refresh_daily(
        conn,
        source,
        BronzeWriter(settings.bronze_uri, settings.storage_options()),
        load_selected_instruments(conn, symbols, exchanges),
        run_id=run_id,
        now=now,
        delay_sec=settings.source_delay_sec,
    )


def refresh_outcome(report: RefreshReport) -> JobOutcome:
    return JobOutcome(
        rows=report.bars_written,
        status=report_status(report),
        detail={
            "symbols_ok": report.symbols_ok,
            "symbols_failed": report.symbols_failed,
            "symbols_empty": report.symbols_empty,
            "raw_captured": report.raw_captured,
            "adjusted": report.adjusted,
            "issues": len(report.issues),
            "failures": report.failures,
        },
    )


def refresh_market(
    conn: psycopg.Connection,
    source: HistoricalSource,
    settings: Settings,
    *,
    run_id: str,
    now: Callable[[], datetime],
    symbols: Sequence[str] | None = None,
    exchanges: Sequence[Exchange] | None = None,
) -> JobOutcome:
    report = run_refresh(
        conn, source, settings, run_id=run_id, now=now, symbols=symbols, exchanges=exchanges
    )
    return refresh_outcome(report)


def rebuild_calendar(
    conn: psycopg.Connection, source: HistoricalSource, *, start: date, end: date
) -> JobOutcome:
    return build_calendar(conn, source, start, end)


def compute_indicators(
    conn: psycopg.Connection, *, symbols: Sequence[str] | None = None
) -> JobOutcome:
    return to_outcome(compute_indicators_daily(conn, symbols))


def futures_daily_bars(conn: psycopg.Connection, *, trading_date: date) -> JobOutcome:
    return futures_daily_to_outcome(build_futures_daily_bars(conn, trading_date=trading_date))


def evaluate_alerts_1d(
    conn: psycopg.Connection,
    *,
    trading_date: date,
    now: datetime,
    publish: Callable[[str, str, str], None] | None = None,
) -> JobOutcome:
    report = evaluate_daily_alerts(
        conn,
        trading_date=trading_date,
        now=now,
        store=PgAlertStore(lambda: conn),
        publish=publish,
    )
    return alerts_to_outcome(report)


def alert_housekeeping(
    conn: psycopg.Connection,
    *,
    now: datetime,
    publish: Callable[[str, str], None],
    publish_notification: Callable[[str, str, str], None] | None = None,
) -> JobOutcome:
    report = run_alert_housekeeping(
        conn,
        now=now,
        publish=publish,
        publish_notification=publish_notification,
    )
    return housekeeping_to_outcome(report)


def check_ohlcv_quality(conn: psycopg.Connection) -> QualityCounts:
    violations = conn.execute(
        """
        SELECT count(*) FILTER (
                   WHERE o.low > least(o.open, o.close) OR o.high < greatest(o.open, o.close)
               ),
               count(*) FILTER (WHERE o.open <= 0 OR o.high <= 0 OR o.low <= 0 OR o.close <= 0),
               count(*) FILTER (WHERE o.volume < 0)
        FROM ohlcv_1d o
        JOIN instruments i ON i.symbol = o.symbol
        WHERE i.market = 'vn'
        """
    ).fetchone()
    off_calendar = conn.execute(
        "SELECT count(*) FROM ohlcv_1d o"
        " JOIN instruments i ON i.symbol = o.symbol"
        " JOIN trading_calendar c ON c.date = o.date AND c.market = 'vn'"
        " WHERE i.market = 'vn' AND NOT c.is_trading_day"
    ).fetchone()
    if violations is None or off_calendar is None:
        raise RuntimeError("quality aggregate returned no row; check the ohlcv_1d schema")
    return QualityCounts(violations[0], violations[1], violations[2], off_calendar[0])


def indicator_row_gap(conn: psycopg.Connection) -> int:
    row = conn.execute(
        """
        SELECT count(*) FROM ohlcv_1d o
        JOIN instruments i ON i.symbol = o.symbol
        WHERE i.market = 'vn'
          AND o.symbol IN (SELECT DISTINCT symbol FROM indicators_daily)
        """
    ).fetchone()
    indicators = conn.execute(
        "SELECT count(*) FROM indicators_daily ind"
        " JOIN instruments i ON i.symbol = ind.symbol"
        " WHERE i.market = 'vn'"
    ).fetchone()
    if row is None or indicators is None:
        raise RuntimeError("row count returned no row; check the ohlcv_1d schema")
    return int(row[0]) - int(indicators[0])
