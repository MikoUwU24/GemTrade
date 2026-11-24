from collections import deque

from gemtrade_data.contracts._generated import Tick

DEFAULT_WINDOW_MS = 10_000

TickKey = tuple[str, int, int, int]


class Deduper:
    """Drops a tick when a *different* source published the same (sym, ts, px, vol) recently.

    Only cross-source repeats are duplicates (the standby replaying what the primary already
    sent); identical trades from one source are genuine and kept. The window runs on arrival
    time, because `ts` is part of the key. Known limit: a genuine repeat from the new source
    within the window of the old source's copy is dropped too.
    """

    def __init__(self, window_ms: int = DEFAULT_WINDOW_MS) -> None:
        self._window_ms = window_ms
        self._published: dict[TickKey, tuple[str, int]] = {}
        self._order: deque[tuple[int, TickKey]] = deque()

    def seen(self, tick: Tick, source: str, now_ms: int) -> bool:
        self._evict(now_ms)
        key = (tick.sym, tick.ts, tick.px, tick.vol)
        previous = self._published.get(key)
        if previous is not None and previous[0] != source:
            return True
        if previous is None:
            self._published[key] = (source, now_ms)
            self._order.append((now_ms, key))
        return False

    def __len__(self) -> int:
        return len(self._published)

    def _evict(self, now_ms: int) -> None:
        while self._order and now_ms - self._order[0][0] > self._window_ms:
            _, key = self._order.popleft()
            del self._published[key]
