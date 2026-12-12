import datetime
import logging
import time
from collections.abc import Callable, Iterable
from typing import Literal, Protocol

import psycopg

from gemtrade_data.contracts._generated import Phase, SessionEvent
from gemtrade_data.marketdata.clock import VIETNAM_TZ

logger = logging.getLogger(__name__)

SESSIONS = (
    (datetime.time(9, 0), datetime.time(11, 30)),
    (datetime.time(13, 0), datetime.time(14, 45)),
)

# Index futures open first (ATO 08:45); a backfill "from the open" starts here.
EARLIEST_OPEN = datetime.time(8, 45)


def earliest_open_ms(day: datetime.date) -> int:
    opening = datetime.datetime.combine(day, EARLIEST_OPEN, tzinfo=VIETNAM_TZ)
    return int(opening.timestamp()) * 1000


SessionPolicy = Callable[[datetime.datetime], bool]
SessionMode = Literal["hose", "always"]
CONTINUOUS_MARKETS = frozenset({"BINANCE"})
# SessionEvent market for index futures: their hours differ from the HNX stocks they are
# listed under in `instruments` (ATO 08:45, ATC 14:30-14:45).
DERIVATIVES_MARKET = "DERIVATIVES"


class TradingCalendar(Protocol):
    def is_trading_day(self, day: datetime.date) -> bool: ...


WEEKEND_START = 5
CALENDAR_RECHECK_S = 300.0
OPEN_PHASES = frozenset({Phase.ATO, Phase.CONT, Phase.ATC})
# Every VN market has closed by then (HOSE ATC ends 14:45); a missed CLOSED must not keep a
# live phase "open" until midnight.
LIVE_PHASE_CUTOFF = datetime.time(15, 0)
# Regular VN sessions close at 14:45 (never before 14:30). A CLOSED recorded at/after this
# time (or after an open phase on the same VN date) guards against HNX PLO (14:45-15:00)
# re-emitting CONT on the same trading date.
POST_CLOSE_GUARD_TIME = datetime.time(14, 30)
MS_PER_SECOND = 1000


def is_weekday(day: datetime.date) -> bool:
    return day.weekday() < WEEKEND_START


class CachedTradingCalendar:
    """Trading days from `load`, which returns None when the calendar has no row for the day.

    The calendar is rebuilt from EOD bars after the close, so today's row is normally missing
    while the market trades: a missing row (or a failed read) means "weekday => trading day".
    Only real rows are cached; a guess is re-checked every `recheck_s` so a holiday row added
    later in the day still wins.
    """

    def __init__(
        self,
        load: Callable[[datetime.date], bool | None],
        *,
        recheck_s: float = CALENDAR_RECHECK_S,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._load = load
        self._recheck_s = recheck_s
        self._monotonic = monotonic
        self._known: dict[datetime.date, bool] = {}
        self._guessed_at: dict[datetime.date, float] = {}

    def is_trading_day(self, day: datetime.date) -> bool:
        if day in self._known:
            return self._known[day]
        guessed_at = self._guessed_at.get(day)
        now = self._monotonic()
        if guessed_at is not None and now - guessed_at < self._recheck_s:
            return is_weekday(day)
        found = self._try_load(day)
        if found is None:
            if guessed_at is None:
                logger.warning(
                    "no trading_calendar row for %s; assuming %s until a row appears",
                    day,
                    "a trading day (weekday)" if is_weekday(day) else "closed (weekend)",
                )
            self._guessed_at[day] = now
            return is_weekday(day)
        self._guessed_at.pop(day, None)
        self._known[day] = found
        return found

    def _try_load(self, day: datetime.date) -> bool | None:
        try:
            return self._load(day)
        except Exception:
            # Session hours must keep working when the database blips: guess and retry later.
            logger.exception("reading trading_calendar for %s failed; using the weekday", day)
            return None


def load_trading_day(conn: psycopg.Connection, day: datetime.date) -> bool | None:
    """The calendar's answer for `day`, or None when it has no row for it."""
    row = conn.execute(
        "SELECT is_trading_day FROM trading_calendar WHERE market = 'vn' AND date = %s",
        (day,),
    )
    found = row.fetchone()
    return None if found is None else bool(found[0])


def _vn_datetime(ts_ms: int) -> datetime.datetime:
    return datetime.datetime.fromtimestamp(ts_ms / MS_PER_SECOND, VIETNAM_TZ)


def _vn_date(ts_ms: int) -> datetime.date:
    return _vn_datetime(ts_ms).date()


class LivePhases:
    """Last phase per market as reported by the feeds (newest event wins).

    A live ATO/CONT/ATC phase is the market itself saying it is open, so it overrides the
    calendar and the hour table (e.g. on a day the calendar does not know yet).
    """

    def __init__(self) -> None:
        self._latest: dict[str, tuple[Phase, int]] = {}
        self._opened_on: dict[str, datetime.date] = {}

    def record(self, event: SessionEvent) -> bool:
        """Store `event`; False when it is older than, or repeats, the known phase, or when
        a post-close CONT arrives for a market already CLOSED on the same VN trading date."""
        last = self._latest.get(event.market)
        if last is not None and (event.ts < last[1] or event.phase == last[0]):
            return False
        event_local = _vn_datetime(event.ts)
        if (
            last is not None
            and last[0] is Phase.CLOSED
            and event.phase is Phase.CONT
            and _vn_date(last[1]) == event_local.date()
            and (
                self._opened_on.get(event.market) == event_local.date()
                or _vn_datetime(last[1]).time() >= POST_CLOSE_GUARD_TIME
            )
        ):
            logger.info(
                "ignoring post-close %s transition for %s on %s (already CLOSED)",
                event.phase.value,
                event.market,
                event_local.date(),
            )
            return False
        if event.phase in OPEN_PHASES:
            self._opened_on[event.market] = event_local.date()
        self._latest[event.market] = (event.phase, event.ts)
        return True

    def latest(self, market: str) -> tuple[Phase, int] | None:
        return self._latest.get(market)

    def is_open(self, market: str, now: datetime.datetime) -> bool:
        last = self._latest.get(market)
        if last is None or last[0] not in OPEN_PHASES:
            return False
        local = now.astimezone(VIETNAM_TZ)
        return _vn_date(last[1]) == local.date() and local.time() < LIVE_PHASE_CUTOFF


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


def session_with_live_phases(
    policy: SessionPolicy, phases: LivePhases, market: str = "HOSE"
) -> SessionPolicy:
    """`policy`, or the live phase of `market` says it is open."""
    return lambda now: policy(now) or phases.is_open(market, now)


def resolve_session_mode(mode: str, market_prefixes: Iterable[str]) -> SessionMode:
    """`auto` follows the markets in play: all-crypto feeds are 24/7, anything else is HOSE."""
    if mode in ("hose", "always"):
        return mode  # type: ignore[return-value]  # narrowed by the check above
    prefixes = list(market_prefixes)
    if prefixes and all(prefix in CONTINUOUS_MARKETS for prefix in prefixes):
        return "always"
    return "hose"
