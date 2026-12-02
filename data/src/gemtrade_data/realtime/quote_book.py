from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, replace

from gemtrade_data.contracts._generated import Quote, Session, Tick

PERCENT = 100
CHG_PCT_DECIMALS = 2

Levels = tuple[tuple[int, int], ...]


@dataclass(frozen=True, slots=True)
class PriceLimits:
    ref: int = 0
    ceil: int = 0
    floor: int = 0


NO_LIMITS = PriceLimits()


@dataclass(frozen=True, slots=True)
class BookLevels:
    sym: str
    bid: Levels
    ask: Levels


@dataclass(frozen=True, slots=True)
class _QuoteState:
    ts: int
    px: int
    open: int
    high: int
    low: int
    vol: int
    bid: Levels = field(default=())
    ask: Levels = field(default=())


def change_pct(chg: int, ref: int) -> float:
    """Always finite: a missing reference (0) reports 0.0, never NaN or inf."""
    if ref == 0:
        return 0.0
    return round(chg * PERCENT / ref, CHG_PCT_DECIMALS)


class QuoteBook:
    """Latest quote per symbol for one trading date; `start_day` resets it."""

    def __init__(self, session_of: Callable[[str], Session]) -> None:
        self._session_of = session_of
        self._limits: Mapping[str, PriceLimits] = {}
        self._states: dict[str, _QuoteState] = {}

    def start_day(self, limits: Mapping[str, PriceLimits]) -> None:
        self._limits = dict(limits)
        self._states.clear()

    def update_limits(self, limits: Mapping[str, PriceLimits]) -> list[str]:
        """Swap in newer limits mid-day, keeping the day's trading state; returns the
        symbols whose limits changed."""
        changed = [sym for sym, value in limits.items() if self._limits.get(sym) != value]
        self._limits = dict(limits)
        return changed

    def current_quote(self, sym: str, ts: int) -> Quote:
        """The traded quote of `sym`, or its opening quote when it has not traded today."""
        state = self._states.get(sym)
        return self._quote(sym, state) if state is not None else self.opening_quote(sym, ts)

    def latest_ts(self, sym: str) -> int | None:
        state = self._states.get(sym)
        return state.ts if state is not None else None

    def reference_of(self, sym: str) -> int | None:
        ref = self._limits.get(sym, NO_LIMITS).ref
        return ref if ref > 0 else None

    def reset(self, sym: str) -> None:
        """Drop accumulated state for `sym` (e.g. when a replay feed rewinds)."""
        self._states.pop(sym, None)

    def restore(self, quote: Quote) -> None:
        """Continue a quote written before a restart (same trading date)."""
        dumped = quote.model_dump(mode="json")
        self._states[quote.sym] = _QuoteState(
            ts=quote.ts,
            px=quote.px,
            open=quote.open,
            high=quote.high,
            low=quote.low,
            vol=quote.vol,
            bid=tuple((px, vol) for px, vol in dumped["bid"]),
            ask=tuple((px, vol) for px, vol in dumped["ask"]),
        )

    def apply(self, tick: Tick) -> Quote:
        previous = self._states.get(tick.sym)
        if previous is None:
            state = _QuoteState(tick.ts, tick.px, tick.px, tick.px, tick.px, tick.vol)
        else:
            # An out-of-order tick still traded (volume, range) but is not the last price.
            is_newest = tick.ts >= previous.ts
            state = replace(
                previous,
                ts=tick.ts if is_newest else previous.ts,
                px=tick.px if is_newest else previous.px,
                high=max(previous.high, tick.px),
                low=min(previous.low, tick.px),
                vol=previous.vol + tick.vol,
            )
        self._states[tick.sym] = state
        return self._quote(tick.sym, state)

    def opening_quote(self, sym: str, ts: int) -> Quote:
        """The quote of a symbol that has not traded yet today: px = ref, no activity.

        It is not kept as state, so the first trade still opens the day normally.
        """
        ref = self._limits.get(sym, NO_LIMITS).ref
        return self._quote(sym, _QuoteState(ts=ts, px=ref, open=0, high=0, low=0, vol=0))

    def apply_book(self, book: BookLevels) -> Quote | None:
        """Attach the top of book; ignored until the symbol has traded today."""
        previous = self._states.get(book.sym)
        if previous is None:
            return None
        state = replace(previous, bid=book.bid, ask=book.ask)
        self._states[book.sym] = state
        return self._quote(book.sym, state)

    def _quote(self, sym: str, state: _QuoteState) -> Quote:
        limits = self._limits.get(sym, NO_LIMITS)
        chg = state.px - limits.ref if limits.ref else 0
        return Quote.model_validate(
            {
                "v": 1,
                "sym": sym,
                "ts": state.ts,
                "px": state.px,
                "ref": limits.ref,
                "ceil": limits.ceil,
                "floor": limits.floor,
                "open": state.open,
                "high": state.high,
                "low": state.low,
                "chg": chg,
                "chgPct": change_pct(chg, limits.ref),
                "vol": state.vol,
                "bid": [list(level) for level in state.bid],
                "ask": [list(level) for level in state.ask],
                "session": self._session_of(sym),
            }
        )
