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

MARKET_CALENDAR_CODES: dict[str, str] = {
    "us": US_CALENDAR_EXCHANGE,
    "xetra": "XETR",
    "lse": "XLON",
    "paris": "XPAR",
    "tse": "XTKS",
}

_UPSERT_MARKET_CALENDAR_SQL = """
INSERT INTO trading_calendar
  (market, date, is_trading_day, opens_at, closes_at, break_starts_at, break_ends_at, source)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (market, date) DO UPDATE SET
  is_trading_day = EXCLUDED.is_trading_day,
  opens_at = EXCLUDED.opens_at,
  closes_at = EXCLUDED.closes_at,
  break_starts_at = EXCLUDED.break_starts_at,
  break_ends_at = EXCLUDED.break_ends_at,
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
    break_starts_at: datetime | None = None
    break_ends_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class _SessionHours:
    opens_at: datetime
    closes_at: datetime
    break_starts_at: datetime | None
    break_ends_at: datetime | None


def _calendar_code(market: str) -> str:
    code = MARKET_CALENDAR_CODES.get(market)
    if code is None:
        known = ", ".join(sorted(MARKET_CALENDAR_CODES))
        raise ValueError(f"Unknown market {market!r} for the calendar job; use one of: {known}")
    return code


def _get_calendar(market: str) -> object:
    return exchange_calendars.get_calendar(_calendar_code(market))


def _get_us_calendar() -> object:
    return _get_calendar(US_MARKET)


def _to_utc(value: object) -> datetime | None:
    # exchange_calendars returns NaT for markets without an intraday break.
    if value is None or str(value) == "NaT":
        return None
    converted: datetime = value.to_pydatetime().astimezone(UTC)  # type: ignore[attr-defined]
    return converted


def default_market_calendar_window(market: str, today: date | None = None) -> tuple[date, date]:
    """Default sync window: today - 30 days through the exchange calendar's last session."""
    anchor = today or datetime.now(UTC).date()
    cal = _get_calendar(market)
    return (anchor - timedelta(days=US_LOOKBACK_DAYS), cal.last_session.date())  # type: ignore[attr-defined]


def default_us_calendar_window(today: date | None = None) -> tuple[date, date]:
    """Default US sync window: today - 30 days through XNYS calendar's last session."""
    return default_market_calendar_window(US_MARKET, today)


def _session_hours(market: str, start: date, end: date) -> dict[date, _SessionHours]:
    cal = _get_calendar(market)
    sessions = cal.sessions_in_range(start.isoformat(), end.isoformat())  # type: ignore[attr-defined]
    hours: dict[date, _SessionHours] = {}
    for session in sessions:
        opens_at = _to_utc(cal.session_open(session))  # type: ignore[attr-defined]
        closes_at = _to_utc(cal.session_close(session))  # type: ignore[attr-defined]
        if opens_at is None or closes_at is None:
            continue
        hours[session.date()] = _SessionHours(
            opens_at=opens_at,
            closes_at=closes_at,
            break_starts_at=_to_utc(cal.session_break_start(session)),  # type: ignore[attr-defined]
            break_ends_at=_to_utc(cal.session_break_end(session)),  # type: ignore[attr-defined]
        )
    return hours


def _calendar_row(market: str, day: date, hours: _SessionHours | None) -> MarketCalendarRow:
    if hours is None:
        return MarketCalendarRow(
            market=market,
            date=day,
            is_trading_day=False,
            opens_at=None,
            closes_at=None,
            source=US_CALENDAR_SOURCE,
        )
    return MarketCalendarRow(
        market=market,
        date=day,
        is_trading_day=True,
        opens_at=hours.opens_at,
        closes_at=hours.closes_at,
        source=US_CALENDAR_SOURCE,
        break_starts_at=hours.break_starts_at,
        break_ends_at=hours.break_ends_at,
    )


def build_market_calendar(market: str, start: date, end: date) -> list[MarketCalendarRow]:
    """One row per calendar day for an international market; early closes and breaks in UTC."""
    _calendar_code(market)
    if start > end:
        return []
    hours = _session_hours(market, start, end)
    days = [start + timedelta(days=offset) for offset in range((end - start).days + 1)]
    return [_calendar_row(market, day, hours.get(day)) for day in days]


def build_us_calendar(start: date, end: date) -> list[MarketCalendarRow]:
    """Build market='us' calendar rows from XNYS sessions, including early closes in UTC."""
    return build_market_calendar(US_MARKET, start, end)


def upsert_market_calendar(conn: psycopg.Connection, rows: Sequence[MarketCalendarRow]) -> int:
    """Idempotently upsert market calendar rows into trading_calendar."""
    if not rows:
        return 0
    payload = [
        (
            row.market,
            row.date,
            row.is_trading_day,
            row.opens_at,
            row.closes_at,
            row.break_starts_at,
            row.break_ends_at,
            row.source,
        )
        for row in rows
    ]
    with conn.cursor() as cur:
        cur.executemany(_UPSERT_MARKET_CALENDAR_SQL, payload)
    return len(payload)


def sync_market_calendar(
    conn: psycopg.Connection,
    market: str,
    *,
    start: date | None = None,
    end: date | None = None,
    today: date | None = None,
) -> JobOutcome:
    """Sync one international market's calendar rows for [start, end] (default: today-30d..last)."""
    default_start, default_end = default_market_calendar_window(market, today)
    window_start = start if start is not None else default_start
    window_end = end if end is not None else default_end
    rows = build_market_calendar(market, window_start, window_end)
    written = upsert_market_calendar(conn, rows)
    trading_days = sum(1 for row in rows if row.is_trading_day)
    return JobOutcome(
        rows=written,
        status="success",
        detail={
            "market": market,
            "start": window_start.isoformat(),
            "end": window_end.isoformat(),
            "trading_days": trading_days,
            "source": US_CALENDAR_SOURCE,
        },
    )


def sync_us_calendar(
    conn: psycopg.Connection,
    *,
    start: date | None = None,
    end: date | None = None,
    today: date | None = None,
) -> JobOutcome:
    """Sync US (XNYS) trading calendar rows for [start, end] (default: today-30d..last)."""
    return sync_market_calendar(conn, US_MARKET, start=start, end=end, today=today)


def last_future_trading_day(conn: psycopg.Connection, market: str) -> date | None:
    """Return the latest date marked is_trading_day=true for the market, or None."""
    row = conn.execute(
        "SELECT max(date) FROM trading_calendar WHERE market = %s AND is_trading_day",
        (market,),
    ).fetchone()
    if row is None:
        return None
    return row[0] if isinstance(row[0], date) else None


def last_future_us_trading_day(conn: psycopg.Connection) -> date | None:
    """Return the latest date marked is_trading_day=true for market='us', or None."""
    row = conn.execute(
        "SELECT max(date) FROM trading_calendar WHERE market = %s AND is_trading_day",
        (US_MARKET,),
    ).fetchone()
    if row is None:
        return None
    return row[0] if isinstance(row[0], date) else None
