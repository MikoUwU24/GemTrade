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
from gemtrade_data.domain import DailyBar, InstrumentInfo, QualityIssue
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


def fetch_with_retry(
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


@dataclass(frozen=True, slots=True)
class SymbolSinks:
    """Where one symbol's fetched records go: the source that parses them, bronze and the DB."""

    conn: psycopg.Connection
    source: HistoricalSource
    bronze: BronzeWriter


@dataclass(frozen=True, slots=True)
class StoreRequest:
    instrument: InstrumentInfo
    records: list[RawRecord]
    window: tuple[date, date]
    run_date: date
    bronze_key: str


@dataclass(frozen=True, slots=True)
class StoredBars:
    written: int
    bars: list[DailyBar]
    issues: list[QualityIssue]


def store_symbol(sinks: SymbolSinks, request: StoreRequest) -> StoredBars:
    """Write bronze, quality-check and upsert one symbol's records; the caller commits."""
    symbol = request.instrument.symbol
    # One bronze file per (run, symbol, fetch): the writer refuses a second write for a key.
    # request is a local BronzeWriteRequest dataclass, not an HTTP request.
    # nosemgrep: python.django.security.injection.request-data-write.request-data-write
    sinks.bronze.write(
        sinks.source.name, BRONZE_DATASET, request.run_date, request.records, request.bronze_key
    )
    bars = sinks.source.parse_daily(symbol, request.instrument.kind, request.records)
    issues = check_daily_bars(bars, load_trading_days(sinks.conn, *request.window))
    kept = valid_bars(bars, issues)
    written = upsert_daily_bars(sinks.conn, kept)
    return StoredBars(written=written, bars=kept, issues=issues)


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
    sinks = SymbolSinks(conn, source, bronze)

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
            records = fetch_with_retry(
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
            stored = store_symbol(
                sinks,
                StoreRequest(
                    instrument=instrument,
                    records=records,
                    window=(symbol_start, end),
                    run_date=run_date,
                    bronze_key=f"{run_id}-{symbol}",
                ),
            )
            conn.commit()
        except SourceAuthError:
            raise
        except Exception as exc:
            conn.rollback()
            logger.exception("ingest failed for %s", symbol)
            report.symbols_failed.append(symbol)
            report.failures[symbol] = repr(exc)
            continue
        report.bars_written += stored.written
        report.issues.extend(stored.issues)
        report.symbols_ok += 1
    return report
