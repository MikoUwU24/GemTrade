from collections.abc import Sequence
from datetime import date, timedelta

import psycopg

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.db.repo import replace_calendar

# DNSE index series each miss the odd session (VNINDEX 2024-08-12, VN30 2025-04-03), so a day
# counts as trading when any of these indices has a bar.
DEFAULT_INDEX_SYMBOLS = ("VNINDEX", "VN30", "HNXINDEX")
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
) -> JobOutcome:
    """Mark a day as trading when any index has a bar for it; avoids a manual holiday list."""
    trading_days = {
        bar.date
        for symbol in index_symbols
        for bar in source.parse_daily(symbol, "index", source.fetch_daily(symbol, start, end))
    }
    if not trading_days and _has_weekday(start, end):
        raise ValueError(
            f"{', '.join(index_symbols)} returned no bars for {start}..{end}; refusing to mark "
            "every day non-trading. Check the source credentials/date range and that the index "
            "symbols exist."
        )
    rows = replace_calendar(conn, start, end, trading_days, source.name)
    return JobOutcome(
        rows=rows,
        status="success",
        detail={"trading_days": len(trading_days), "index_symbols": list(index_symbols)},
    )
