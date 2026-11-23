from collections.abc import Sequence
from datetime import date, timedelta

import psycopg

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.db.repo import replace_calendar
from gemtrade_data.domain import InstrumentKind

# DNSE index series have holes (VNINDEX misses ~30 sessions in 2020-2021 and 2024-08-12; VN30
# and HNX start mid-2020), so a day counts as trading when any of these indices or liquid
# blue chips has a bar.
DEFAULT_INDEX_SYMBOLS = ("VNINDEX", "VN30", "HNXINDEX")
DEFAULT_STOCK_SYMBOLS = ("FPT", "VNM", "SSI", "ACB")
WEEKEND_START = 5


def _has_weekday(start: date, end: date) -> bool:
    days = (end - start).days + 1
    return any((start + timedelta(days=offset)).weekday() < WEEKEND_START for offset in range(days))


def build_calendar(
    conn: psycopg.Connection,
    source: HistoricalSource,
    start: date,
    end: date,
    index_symbols: Sequence[str] = DEFAULT_INDEX_SYMBOLS,
    stock_symbols: Sequence[str] = DEFAULT_STOCK_SYMBOLS,
) -> JobOutcome:
    """Mark a day as trading when any reference symbol has a bar; avoids a manual holiday list."""
    references: list[tuple[str, InstrumentKind]] = [
        *((symbol, "index") for symbol in index_symbols),
        *((symbol, "stock") for symbol in stock_symbols),
    ]
    trading_days = {
        bar.date
        for symbol, kind in references
        for bar in source.parse_daily(symbol, kind, source.fetch_daily(symbol, start, end))
    }
    if not trading_days and _has_weekday(start, end):
        raise ValueError(
            f"{', '.join(symbol for symbol, _ in references)} returned no bars for "
            f"{start}..{end}; refusing to mark every day non-trading. Check the source "
            "credentials/date range and that the index and stock symbols exist."
        )
    rows = replace_calendar(conn, start, end, trading_days, source.name)
    return JobOutcome(
        rows=rows,
        status="success",
        detail={
            "trading_days": len(trading_days),
            "index_symbols": list(index_symbols),
            "stock_symbols": list(stock_symbols),
        },
    )
