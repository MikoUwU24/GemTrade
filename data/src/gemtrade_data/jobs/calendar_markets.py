from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

import exchange_calendars
import psycopg

from gemtrade_data.db.job_runs import JobOutcome

US_CALENDAR_EXCHANGE = "XNYS"
US_MARKET = "us"
US_CALENDAR_SOURCE = "exchange_calendars"
US_CALENDAR_JOB_NAME = "build_calendar_us"
US_LOOKBACK_DAYS = 30
US_CALENDAR_MIN_FUTURE_DAYS = 90

_UPSERT_MARKET_CALENDAR_SQL = """
INSERT INTO trading_calendar (market, date, is_trading_day, opens_at, closes_at, source)
VALUES (%s, %s, %s, %s, %s, %s)
ON CONFLICT (market, date) DO UPDATE SET
  is_trading_day = EXCLUDED.is_trading_day,
  opens_at = EXCLUDED.opens_at,
  closes_at = EXCLUDED.closes_at,
  source = EXCLUDED.source
"""


@dataclass(frozen=True, slots=True)
class MarketCalendarRow:
    market: str
    date: date
    is_trading_day: bool
    opens_at: datetime | None
    closes_at: datetime | None
    source: str


def _get_us_calendar() -> object:
    return exchange_calendars.get_calendar(US_CALENDAR_EXCHANGE)


def default_us_calendar_window(today: date | None = None) -> tuple[date, date]:
    """Default US sync window: today - 30 days through XNYS calendar's last session."""
    anchor = today or datetime.now(UTC).date()
    cal = _get_us_calendar()
    return (anchor - timedelta(days=US_LOOKBACK_DAYS), cal.last_session.date())  # type: ignore[attr-defined]


def build_us_calendar(start: date, end: date) -> list[MarketCalendarRow]:
    """Build market='us' calendar rows from XNYS sessions, including early closes in UTC."""
    if start > end:
        return []
    cal = _get_us_calendar()
    sessions = cal.sessions_in_range(start.isoformat(), end.isoformat())  # type: ignore[attr-defined]
    session_hours: dict[date, tuple[datetime, datetime]] = {}
    for session in sessions:
        opens_at = cal.session_open(session).to_pydatetime().astimezone(UTC)  # type: ignore[attr-defined]
        closes_at = cal.session_close(session).to_pydatetime().astimezone(UTC)  # type: ignore[attr-defined]
        session_hours[session.date()] = (opens_at, closes_at)

    day_count = (end - start).days + 1
    rows: list[MarketCalendarRow] = []
    for offset in range(day_count):
        day = start + timedelta(days=offset)
        hours = session_hours.get(day)
        if hours is None:
            rows.append(
                MarketCalendarRow(
                    market=US_MARKET,
                    date=day,
                    is_trading_day=False,
                    opens_at=None,
                    closes_at=None,
                    source=US_CALENDAR_SOURCE,
                )
            )
        else:
            opens_at, closes_at = hours
            rows.append(
                MarketCalendarRow(
                    market=US_MARKET,
                    date=day,
                    is_trading_day=True,
                    opens_at=opens_at,
                    closes_at=closes_at,
                    source=US_CALENDAR_SOURCE,
                )
            )
    return rows


def upsert_market_calendar(conn: psycopg.Connection, rows: Sequence[MarketCalendarRow]) -> int:
    """Idempotently upsert market calendar rows into trading_calendar."""
    if not rows:
        return 0
    payload = [
        (row.market, row.date, row.is_trading_day, row.opens_at, row.closes_at, row.source)
        for row in rows
    ]
    with conn.cursor() as cur:
        cur.executemany(_UPSERT_MARKET_CALENDAR_SQL, payload)
    return len(payload)


def sync_us_calendar(
    conn: psycopg.Connection,
    *,
    start: date | None = None,
    end: date | None = None,
    today: date | None = None,
) -> JobOutcome:
    """Sync US (XNYS) trading calendar rows for [start, end] (default: today-30d..last)."""
    default_start, default_end = default_us_calendar_window(today)
    window_start = start if start is not None else default_start
    window_end = end if end is not None else default_end
    rows = build_us_calendar(window_start, window_end)
    written = upsert_market_calendar(conn, rows)
    trading_days = sum(1 for row in rows if row.is_trading_day)
    return JobOutcome(
        rows=written,
        status="success",
        detail={
            "market": US_MARKET,
            "start": window_start.isoformat(),
            "end": window_end.isoformat(),
            "trading_days": trading_days,
            "source": US_CALENDAR_SOURCE,
        },
    )


def last_future_us_trading_day(conn: psycopg.Connection) -> date | None:
    """Return the latest date marked is_trading_day=true for market='us', or None."""
    row = conn.execute(
        "SELECT max(date) FROM trading_calendar WHERE market = %s AND is_trading_day",
        (US_MARKET,),
    ).fetchone()
    if row is None:
        return None
    return row[0] if isinstance(row[0], date) else None
