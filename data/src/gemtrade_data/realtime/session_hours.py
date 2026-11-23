import datetime
import logging
from collections.abc import Callable
from typing import Protocol

import psycopg

from gemtrade_data.marketdata.clock import VIETNAM_TZ

logger = logging.getLogger(__name__)

SESSIONS = (
    (datetime.time(9, 0), datetime.time(11, 30)),
    (datetime.time(13, 0), datetime.time(14, 45)),
)


class TradingCalendar(Protocol):
    def is_trading_day(self, day: datetime.date) -> bool: ...


class CachedTradingCalendar:
    """Asks `load` once per date; the calendar does not change within a day."""

    def __init__(self, load: Callable[[datetime.date], bool]) -> None:
        self._load = load
        self._cache: dict[datetime.date, bool] = {}

    def is_trading_day(self, day: datetime.date) -> bool:
        if day not in self._cache:
            self._cache[day] = self._load(day)
        return self._cache[day]


def load_trading_day(conn: psycopg.Connection, day: datetime.date) -> bool:
    row = conn.execute("SELECT is_trading_day FROM trading_calendar WHERE date = %s", (day,))
    found = row.fetchone()
    if found is None:
        logger.warning(
            "no trading_calendar row for %s; treating it as closed (run build-calendar)",
            day,
        )
        return False
    return bool(found[0])


def in_session(now: datetime.datetime, calendar: TradingCalendar) -> bool:
    local = now.astimezone(VIETNAM_TZ)
    if not calendar.is_trading_day(local.date()):
        return False
    return any(start <= local.time() < end for start, end in SESSIONS)
