import logging
from collections.abc import Iterable
from dataclasses import dataclass, replace

from gemtrade_data.contracts._generated import Tick

logger = logging.getLogger(__name__)

MINUTE_MS = 60_000
DEFAULT_LATE_MS = 5_000


@dataclass(frozen=True, slots=True)
class Bar1m:
    start_ms: int
    open: int
    high: int
    low: int
    close: int
    volume: int

    @property
    def end_ms(self) -> int:
        return self.start_ms + MINUTE_MS

    def with_trade(self, px: int, vol: int) -> "Bar1m":
        return replace(
            self,
            high=max(self.high, px),
            low=min(self.low, px),
            close=px,
            volume=self.volume + vol,
        )

    def as_tuple(self) -> tuple[int, int, int, int, int, int]:
        """The wire shape of `bar1mSchema`: [bucketStartMs, o, h, l, c, v]."""
        return (self.start_ms, self.open, self.high, self.low, self.close, self.volume)


@dataclass(frozen=True, slots=True)
class BarUpdate:
    sym: str
    bar: Bar1m
    closed: bool
    revised: bool


def minute_start(ts_ms: int) -> int:
    return ts_ms - ts_ms % MINUTE_MS


def _new_bar(tick: Tick, start_ms: int) -> Bar1m:
    return Bar1m(start_ms, tick.px, tick.px, tick.px, tick.px, tick.vol)


class BarBuilder:
    """Builds 1-minute bars per symbol from event time (`tick.ts`).

    A bar closes when a tick of a later minute arrives or when `close_due` sees the clock
    pass its end + `late_ms`. Closed bars stay revisable while the symbol's event-time
    watermark (its newest tick ts) is at most `late_ms` past their end; later ticks are dropped and
    counted in `late_dropped`, because the EOD batch is the source of truth for them.
    """

    def __init__(self, late_ms: int = DEFAULT_LATE_MS) -> None:
        self._late_ms = late_ms
        self._open: dict[str, Bar1m] = {}
        self._closed: dict[str, dict[int, Bar1m]] = {}
        # Per symbol: feeds are not aligned (crypto vs VN, a lagging source), so another
        # symbol's newer tick must not make this one's ticks late.
        self._watermarks_ms: dict[str, int] = {}
        self.late_dropped = 0

    def restore(self, sym: str, bar: Bar1m, *, closed: bool) -> None:
        """Seed state written before a restart, so pending ticks continue that bar."""
        if closed:
            self._closed.setdefault(sym, {})[bar.start_ms] = bar
        else:
            self._open[sym] = bar

    def reset(self, sym: str) -> None:
        """Drop accumulated bars and watermark for `sym` (e.g. when a replay feed rewinds)."""
        self._open.pop(sym, None)
        self._closed.pop(sym, None)
        self._watermarks_ms.pop(sym, None)

    def add(self, tick: Tick) -> list[BarUpdate]:
        watermark_ms = max(self._watermarks_ms.get(tick.sym, 0), tick.ts)
        self._watermarks_ms[tick.sym] = watermark_ms
        self._evict_expired(tick.sym, watermark_ms)
        start_ms = minute_start(tick.ts)
        current = self._open.get(tick.sym)
        if current is not None and start_ms == current.start_ms:
            return [self._update_open(tick.sym, current.with_trade(tick.px, tick.vol))]
        retained = self._closed.get(tick.sym, {})
        if start_ms in retained:
            return [self._revise(tick, retained[start_ms])]
        if current is not None and start_ms < current.start_ms:
            return self._drop_late(tick)
        if start_ms + MINUTE_MS + self._late_ms < watermark_ms:
            return self._drop_late(tick)
        updates = [self._close(tick.sym, current)] if current is not None else []
        updates.append(self._update_open(tick.sym, _new_bar(tick, start_ms)))
        return updates

    def close_due(self, now_ms: int) -> list[BarUpdate]:
        due = [sym for sym, bar in self._open.items() if now_ms >= bar.end_ms + self._late_ms]
        return [self._close(sym, self._open[sym]) for sym in due]

    def close_symbols(self, symbols: Iterable[str]) -> list[BarUpdate]:
        """Close open bars now, e.g. when their market reports CLOSED."""
        return [self._close(sym, self._open[sym]) for sym in symbols if sym in self._open]

    def _update_open(self, sym: str, bar: Bar1m) -> BarUpdate:
        self._open[sym] = bar
        return BarUpdate(sym, bar, closed=False, revised=False)

    def _close(self, sym: str, bar: Bar1m) -> BarUpdate:
        del self._open[sym]
        self._closed.setdefault(sym, {})[bar.start_ms] = bar
        return BarUpdate(sym, bar, closed=True, revised=False)

    def _revise(self, tick: Tick, bar: Bar1m) -> BarUpdate:
        revised = bar.with_trade(tick.px, tick.vol)
        self._closed[tick.sym][bar.start_ms] = revised
        return BarUpdate(tick.sym, revised, closed=True, revised=True)

    def _drop_late(self, tick: Tick) -> list[BarUpdate]:
        self.late_dropped += 1
        logger.info(
            "dropped late tick %s ts=%d (watermark %d)",
            tick.sym,
            tick.ts,
            self._watermarks_ms[tick.sym],
        )
        return []

    def _evict_expired(self, sym: str, watermark_ms: int) -> None:
        retained = self._closed.get(sym)
        if not retained:
            return
        expired = [
            start for start, bar in retained.items() if bar.end_ms + self._late_ms < watermark_ms
        ]
        for start in expired:
            del retained[start]
