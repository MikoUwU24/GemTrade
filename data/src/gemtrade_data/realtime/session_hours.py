import datetime
import logging
from collections.abc import Callable, Iterable
from typing import Literal, Protocol

import psycopg

from gemtrade_data.marketdata.clock import VIETNAM_TZ

logger = logging.getLogger(__name__)

SESSIONS = (
    (datetime.time(9, 0), datetime.time(11, 30)),
    (datetime.time(13, 0), datetime.time(14, 45)),
)


SessionPolicy = Callable[[datetime.datetime], bool]
SessionMode = Literal["hose", "always"]
CONTINUOUS_MARKETS = frozenset({"BINANCE"})
# SessionEvent market for index futures: their hours differ from the HNX stocks they are
# listed under in `instruments` (ATO 08:45, ATC 14:30-14:45).
DERIVATIVES_MARKET = "DERIVATIVES"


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


def always_in_session(now: datetime.datetime) -> bool:
    """Policy for 24/7 markets such as crypto: silence is always a fault."""
    del now
    return True


def hose_policy(calendar: TradingCalendar) -> SessionPolicy:
    return lambda now: in_session(now, calendar)


def resolve_session_mode(mode: str, market_prefixes: Iterable[str]) -> SessionMode:
    """`auto` follows the markets in play: all-crypto feeds are 24/7, anything else is HOSE."""
    if mode in ("hose", "always"):
        return mode  # type: ignore[return-value]  # narrowed by the check above
    prefixes = list(market_prefixes)
    if prefixes and all(prefix in CONTINUOUS_MARKETS for prefix in prefixes):
        return "always"
    return "hose"
