"""Client-side DNSE REST quotas, shared by every source using the same API key.

DNSE limits per key and endpoint (docs/superpowers/notes/p2-dnse-stream.md): trades
10,000/h and 100,000/day; trading-session 1,000/h. A 403 quota error would otherwise take
out both the rest_poll standby and the stream's reconnect backfill for the rest of the day.
"""

import datetime
import threading

from gemtrade_data.adapters.base import SourceUnavailable
from gemtrade_data.marketdata.clock import VIETNAM_TZ, MarketClock

TRADES_HOURLY_LIMIT = 10_000
TRADES_DAILY_LIMIT = 100_000
SESSION_HOURLY_LIMIT = 1_000
# Conservative assumption from the foreign-trading spike; no quota header was observed.
FOREIGN_HOURLY_LIMIT = 1_000
# secdef: 1,000/h (DNSE docs) and 10,000/day (X-RateLimit-Limit seen 2026-11-24).
SECDEF_HOURLY_LIMIT = 1_000
SECDEF_DAILY_LIMIT = 10_000
# rest_poll may spend this share of each window; the rest stays free for stream backfill.
POLL_SHARE = 0.7


class BudgetExhaustedError(SourceUnavailable):
    """Our own quota guard refused a request; DNSE was not called."""


class RequestBudget:
    """Fixed hourly / daily request windows in Vietnam time. Thread-safe: REST calls run in
    worker threads.

    `share` caps a caller at that fraction of each limit, so a low-priority caller (polling)
    cannot starve a high-priority one (backfill, `share=1`).
    """

    def __init__(
        self, name: str, *, hourly_limit: int, daily_limit: int | None, clock: MarketClock
    ) -> None:
        self.name = name
        self._hourly_limit = hourly_limit
        self._daily_limit = daily_limit
        self._clock = clock
        self._lock = threading.Lock()
        self._hour: tuple[datetime.date, int] | None = None
        self._day: datetime.date | None = None
        self._used_hour = 0
        self._used_day = 0

    def try_acquire(self, share: float = 1.0) -> bool:
        local = self._clock.now().astimezone(VIETNAM_TZ)
        hour = (local.date(), local.hour)
        with self._lock:
            if hour != self._hour:
                self._hour, self._used_hour = hour, 0
            if local.date() != self._day:
                self._day, self._used_day = local.date(), 0
            if self._used_hour >= self._hourly_limit * share:
                return False
            if self._daily_limit is not None and self._used_day >= self._daily_limit * share:
                return False
            self._used_hour += 1
            self._used_day += 1
            return True

    def refuse(self, what: str) -> BudgetExhaustedError:
        return BudgetExhaustedError(
            f"{what}: GemTrade's DNSE {self.name} budget is spent for this hour/day "
            "(shared by rest_poll and stream backfill); waiting for the next window"
        )


def trades_budget(clock: MarketClock) -> RequestBudget:
    return RequestBudget(
        "trades", hourly_limit=TRADES_HOURLY_LIMIT, daily_limit=TRADES_DAILY_LIMIT, clock=clock
    )


def session_budget(clock: MarketClock) -> RequestBudget:
    return RequestBudget(
        "trading-session", hourly_limit=SESSION_HOURLY_LIMIT, daily_limit=None, clock=clock
    )


def secdef_budget(clock: MarketClock) -> RequestBudget:
    return RequestBudget(
        "secdef", hourly_limit=SECDEF_HOURLY_LIMIT, daily_limit=SECDEF_DAILY_LIMIT, clock=clock
    )


def foreign_budget(clock: MarketClock) -> RequestBudget:
    return RequestBudget(
        "foreign-trading", hourly_limit=FOREIGN_HOURLY_LIMIT, daily_limit=None, clock=clock
    )
