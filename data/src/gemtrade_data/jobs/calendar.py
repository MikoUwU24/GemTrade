from datetime import date, timedelta

import psycopg

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.db.repo import replace_calendar

DEFAULT_INDEX_SYMBOL = "VNINDEX"
WEEKEND_START = 5


def _has_weekday(start: date, end: date) -> bool:
    days = (end - start).days + 1
    return any((start + timedelta(days=offset)).weekday() < WEEKEND_START for offset in range(days))


def build_calendar(
    conn: psycopg.Connection,
    source: HistoricalSource,
    start: date,
    end: date,
    index_symbol: str = DEFAULT_INDEX_SYMBOL,
) -> JobOutcome:
    """Mark a day as trading when the index has a bar for it; avoids a manual holiday list."""
    records = source.fetch_daily(index_symbol, start, end)
    bars = source.parse_daily(index_symbol, "index", records)
    trading_days = {bar.date for bar in bars}
    if not trading_days and _has_weekday(start, end):
        raise ValueError(
            f"{index_symbol} returned no bars for {start}..{end}; refusing to mark every day "
            "non-trading. Check the source credentials/date range and that the index symbol exists."
        )
    rows = replace_calendar(conn, start, end, trading_days, source.name)
    return JobOutcome(
        rows=rows,
        status="success",
        detail={"trading_days": len(trading_days), "index_symbol": index_symbol},
    )
