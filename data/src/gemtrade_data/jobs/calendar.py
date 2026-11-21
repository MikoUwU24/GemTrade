from datetime import date

import psycopg

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.db.repo import replace_calendar

DEFAULT_INDEX_SYMBOL = "VNINDEX"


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
    rows = replace_calendar(conn, start, end, trading_days, source.name)
    return JobOutcome(
        rows=rows,
        status="success",
        detail={"trading_days": len(trading_days), "index_symbol": index_symbol},
    )
