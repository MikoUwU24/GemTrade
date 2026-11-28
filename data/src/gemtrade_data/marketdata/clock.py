import datetime
from collections.abc import Callable
from typing import Protocol
from zoneinfo import ZoneInfo

VIETNAM_TZ = ZoneInfo("Asia/Ho_Chi_Minh")


def _utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.UTC)


class MarketClock(Protocol):
    def now(self) -> datetime.datetime:
        """Aware UTC time."""
        ...

    def trading_date(self) -> datetime.date:
        """Calendar date in Vietnam time."""
        ...


class LiveClock:
    def __init__(self, clock_fn: Callable[[], datetime.datetime] = _utc_now) -> None:
        self._clock_fn = clock_fn

    def now(self) -> datetime.datetime:
        return self._clock_fn()

    def trading_date(self) -> datetime.date:
        return self.now().astimezone(VIETNAM_TZ).date()


class ReplayClock:
    def __init__(self) -> None:
        self._ts_ms = 0

    def advance_to(self, ts_ms: int) -> None:
        # Replay files can contain out-of-order ticks; time must never run backwards.
        self._ts_ms = max(self._ts_ms, ts_ms)

    def reset_to(self, ts_ms: int) -> None:
        """Rewind the replay clock when a looped or restarted feed jumps back."""
        self._ts_ms = ts_ms

    def now(self) -> datetime.datetime:
        return datetime.datetime.fromtimestamp(self._ts_ms / 1000, tz=datetime.UTC)

    def trading_date(self) -> datetime.date:
        return self.now().astimezone(VIETNAM_TZ).date()
