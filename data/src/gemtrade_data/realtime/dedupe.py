from collections import deque

from gemtrade_data.contracts._generated import Tick

DEFAULT_WINDOW_MS = 10_000

TickKey = tuple[str, int, int, int]


class Deduper:
    """Drops ticks already seen within `window_ms` of arrival time, keyed on (sym, ts, px, vol).

    The window runs on arrival time, not tick `ts`, because `ts` is part of the key: two sources
    replaying the same trade carry the same `ts` but reach us at different moments.
    """

    def __init__(self, window_ms: int = DEFAULT_WINDOW_MS) -> None:
        self._window_ms = window_ms
        self._seen_at: dict[TickKey, int] = {}
        self._order: deque[tuple[int, TickKey]] = deque()

    def seen(self, tick: Tick, now_ms: int) -> bool:
        self._evict(now_ms)
        key = (tick.sym, tick.ts, tick.px, tick.vol)
        if key in self._seen_at:
            return True
        self._seen_at[key] = now_ms
        self._order.append((now_ms, key))
        return False

    def __len__(self) -> int:
        return len(self._seen_at)

    def _evict(self, now_ms: int) -> None:
        while self._order and now_ms - self._order[0][0] > self._window_ms:
            _, key = self._order.popleft()
            del self._seen_at[key]
