import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import psycopg

from gemtrade_data.adapters.base import HistoricalSource, RawRecord, SourceAuthError
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.db.repo import last_bar_dates, load_trading_days, upsert_daily_bars
from gemtrade_data.domain import InstrumentInfo, QualityIssue
from gemtrade_data.quality import check_daily_bars, valid_bars

BRONZE_DATASET = "ohlcv_1d"
VN_TIMEZONE = ZoneInfo("Asia/Ho_Chi_Minh")
logger = logging.getLogger(__name__)


@dataclass(slots=True)
class IngestReport:
    symbols_ok: int = 0
    symbols_failed: list[str] = field(default_factory=list)
    symbols_empty: list[str] = field(default_factory=list)
    bars_written: int = 0
    issues: list[QualityIssue] = field(default_factory=list)
    failures: dict[str, str] = field(default_factory=dict)


def vn_today() -> date:
    return datetime.now(VN_TIMEZONE).date()


def _fetch_with_retry(
    source: HistoricalSource,
    symbol: str,
    start: date,
    end: date,
    *,
    max_retries: int,
    delay_sec: float,
    sleep: Callable[[float], None],
) -> list[RawRecord] | None:
    """Return None once retries are exhausted; SourceAuthError is deliberately not caught."""
    for attempt in range(max_retries):
        try:
            return source.fetch_daily(symbol, start, end)
        except ConnectionError:
            if attempt + 1 < max_retries:
                sleep(delay_sec * 2**attempt)
    return None


def _store_symbol(
    conn: psycopg.Connection,
    source: HistoricalSource,
    bronze: BronzeWriter,
    instrument: InstrumentInfo,
    records: list[RawRecord],
    window: tuple[date, date],
    run_id: str,
    run_date: date,
    report: IngestReport,
) -> int:
    symbol = instrument.symbol
    # One bronze file per (run, symbol): the writer refuses a second write for the same run id.
    bronze.write(source.name, BRONZE_DATASET, run_date, records, f"{run_id}-{symbol}")
    bars = source.parse_daily(symbol, instrument.kind, records)
    issues = check_daily_bars(bars, load_trading_days(conn, *window))
    written = upsert_daily_bars(conn, valid_bars(bars, issues))
    conn.commit()
    report.issues.extend(issues)
    return written


def ingest_daily(
    conn: psycopg.Connection,
    source: HistoricalSource,
    bronze: BronzeWriter,
    instruments: Sequence[InstrumentInfo],
    start: date,
    end: date,
    *,
    run_id: str,
    incremental: bool = False,
    delay_sec: float = 0.0,
    max_retries: int = 3,
    sleep: Callable[[float], None] = time.sleep,
    today: Callable[[], date] = vn_today,
) -> IngestReport:
    report = IngestReport()
    last_dates = last_bar_dates(conn) if incremental else {}
    run_date = today()

    for position, instrument in enumerate(instruments):
        symbol = instrument.symbol
        symbol_start = start
        if symbol in last_dates:
            symbol_start = last_dates[symbol] + timedelta(days=1)
        if symbol_start > end:
            continue
        if position > 0:
            sleep(delay_sec)

        try:
            records = _fetch_with_retry(
                source,
                symbol,
                symbol_start,
                end,
                max_retries=max_retries,
                delay_sec=delay_sec,
                sleep=sleep,
            )
        except SourceAuthError:
            raise
        except Exception as exc:
            logger.exception("fetch failed for %s", symbol)
            report.symbols_failed.append(symbol)
            report.failures[symbol] = repr(exc)
            continue
        if records is None:
            report.symbols_failed.append(symbol)
            continue
        if not records:
            report.symbols_empty.append(symbol)
            continue

        try:
            report.bars_written += _store_symbol(
                conn,
                source,
                bronze,
                instrument,
                records,
                (symbol_start, end),
                run_id,
                run_date,
                report,
            )
        except SourceAuthError:
            raise
        except Exception as exc:
            conn.rollback()
            logger.exception("ingest failed for %s", symbol)
            report.symbols_failed.append(symbol)
            report.failures[symbol] = repr(exc)
            continue
        report.symbols_ok += 1
    return report
