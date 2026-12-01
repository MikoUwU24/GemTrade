"""In-memory alert engine for 1m bar-closed and tick-price alerts inside the processor."""

from __future__ import annotations

import datetime
from bisect import bisect_left, bisect_right
from collections import deque
from dataclasses import dataclass, replace

from gemtrade_data.alerts.evaluator import SeriesSnapshot
from gemtrade_data.alerts.firing_policy import may_fire
from gemtrade_data.alerts.indicator_bank import IndicatorBank, indicator_key
from gemtrade_data.alerts.model import AlertState, BarInput
from gemtrade_data.alerts.store import AlertRow, AlertStore, Firing
from gemtrade_data.contracts._generated import (
    ChangePctOperand,
    Condition,
    ConstOperand,
    IndicatorOperand,
    IndicatorParams,
    Operand,
    PriceOperand,
    VolumeOperand,
)
from gemtrade_data.marketdata.clock import VIETNAM_TZ, MarketClock
from gemtrade_data.realtime.bars_repo import DEFAULT_RECENT_BARS_LIMIT

TIMEFRAME_1M = "1m"
MINUTE_MS = 60_000
MS_PER_SECOND = 1_000


def _to_ms(moment: datetime.datetime) -> int:
    return int(moment.timestamp() * MS_PER_SECOND)


def _to_alert_state(row: AlertRow) -> AlertState:
    last_fired_at_ms = _to_ms(row.last_fired_at) if row.last_fired_at is not None else None
    last_fired_bar_ts_ms = (
        _to_ms(row.last_fired_bar_ts) if row.last_fired_bar_ts is not None else None
    )
    fired_ts = row.last_fired_bar_ts or row.last_fired_at
    last_fired_trading_date = (
        fired_ts.astimezone(VIETNAM_TZ).date() if fired_ts is not None else None
    )
    return AlertState(
        id=row.id,
        mode=row.mode,
        cooldown_sec=row.cooldown_sec,
        status=row.status,
        last_fired_at_ms=last_fired_at_ms,
        last_fired_bar_ts_ms=last_fired_bar_ts_ms,
        last_fired_trading_date=last_fired_trading_date,
    )


def _extract_indicators(condition: Condition) -> list[IndicatorParams]:
    params: list[IndicatorParams] = []
    for clause in condition.all:
        for operand in (clause.left.root, clause.right.root):
            if isinstance(operand, IndicatorOperand):
                params.append(operand.params)
    return params


def _extract_tick_price_spec(condition: Condition) -> tuple[str, float]:
    if len(condition.all) != 1:
        raise ValueError(f"Expected single-clause tick-price condition, got {len(condition.all)}")
    clause = condition.all[0]
    left = clause.left.root
    right = clause.right.root
    op = clause.op.value
    if not isinstance(left, PriceOperand) or not isinstance(right, ConstOperand):
        raise ValueError("Expected tick-price condition with price on left and const on right")
    if op not in (">=", "<="):
        raise ValueError(f"Unsupported tick-price operator {op!r}; expected '>=' or '<='")
    return op, float(right.value)


@dataclass(frozen=True, slots=True)
class _CompiledOperand:
    kind: str
    const_value: float = 0.0
    indicator_key: str = ""
    output: str | None = None

    def current(self, snapshot: SeriesSnapshot) -> float | None:
        if self.kind == "price":
            return float(snapshot.current_price)
        if self.kind == "volume":
            return float(snapshot.current_volume)
        if self.kind == "changePct":
            return snapshot.current_change_pct
        if self.kind == "const":
            return self.const_value
        return snapshot.bank.value(self.indicator_key, self.output)

    def previous(self, snapshot: SeriesSnapshot) -> float | None:
        if self.kind == "price":
            return None if snapshot.previous_price is None else float(snapshot.previous_price)
        if self.kind == "volume":
            return None if snapshot.previous_volume is None else float(snapshot.previous_volume)
        if self.kind == "changePct":
            return snapshot.previous_change_pct
        if self.kind == "const":
            return self.const_value
        return snapshot.bank.previous(self.indicator_key, self.output)


@dataclass(frozen=True, slots=True)
class _CompiledClause:
    left: _CompiledOperand
    op: str
    right: _CompiledOperand

    def evaluate(self, snapshot: SeriesSnapshot) -> bool:
        cur_left = self.left.current(snapshot)
        cur_right = self.right.current(snapshot)
        if cur_left is None or cur_right is None:
            return False
        op = self.op
        if op == ">":
            return cur_left > cur_right
        if op == "<":
            return cur_left < cur_right
        if op == ">=":
            return cur_left >= cur_right
        if op == "<=":
            return cur_left <= cur_right
        prev_left = self.left.previous(snapshot)
        prev_right = self.right.previous(snapshot)
        if prev_left is None or prev_right is None:
            return False
        if op == "crosses_above":
            return prev_left <= prev_right and cur_left > cur_right
        if op == "crosses_below":
            return prev_left >= prev_right and cur_left < cur_right
        raise ValueError(f"Unsupported alert operator: {op!r}")


def _compile_operand(operand: Operand) -> _CompiledOperand:
    match operand.root:
        case PriceOperand():
            return _CompiledOperand("price")
        case VolumeOperand():
            return _CompiledOperand("volume")
        case ChangePctOperand():
            return _CompiledOperand("changePct")
        case ConstOperand(value=value):
            return _CompiledOperand("const", const_value=float(value))
        case IndicatorOperand(params=params, output=output):
            return _CompiledOperand("indicator", indicator_key=indicator_key(params), output=output)


def _compile_condition(condition: Condition) -> tuple[_CompiledClause, ...]:
    return tuple(
        _CompiledClause(
            left=_compile_operand(clause.left),
            op=clause.op.value,
            right=_compile_operand(clause.right),
        )
        for clause in condition.all
    )


@dataclass(slots=True)
class _ActiveAlert:
    row: AlertRow
    state: AlertState
    expires_at_ms: int
    tick_op: str | None = None
    tick_threshold: float | None = None
    compiled: tuple[_CompiledClause, ...] = ()


@dataclass(slots=True)
class _PriceIndex:
    """Sorted parallel threshold/alert lists for fast C-level bisect on ticks."""

    gte_thresholds: list[float]
    gte_alerts: list[_ActiveAlert]
    lte_thresholds: list[float]
    lte_alerts: list[_ActiveAlert]

    @classmethod
    def empty(cls) -> _PriceIndex:
        return cls([], [], [], [])

    def add(self, alert: _ActiveAlert) -> None:
        assert alert.tick_op is not None and alert.tick_threshold is not None
        if alert.tick_op == ">=":
            idx = bisect_right(self.gte_thresholds, alert.tick_threshold)
            self.gte_thresholds.insert(idx, alert.tick_threshold)
            self.gte_alerts.insert(idx, alert)
        else:
            idx = bisect_right(self.lte_thresholds, alert.tick_threshold)
            self.lte_thresholds.insert(idx, alert.tick_threshold)
            self.lte_alerts.insert(idx, alert)

    def remove(self, alert_id: str) -> None:
        for thresholds, alerts in (
            (self.gte_thresholds, self.gte_alerts),
            (self.lte_thresholds, self.lte_alerts),
        ):
            for idx, entry in enumerate(alerts):
                if entry.row.id == alert_id:
                    del thresholds[idx]
                    del alerts[idx]
                    return

    def is_empty(self) -> bool:
        return not self.gte_alerts and not self.lte_alerts


class AlertEngine:
    """Evaluates active 1m alerts on ticks (tick-price) and closed 1m bars."""

    def __init__(
        self,
        store: AlertStore,
        clock: MarketClock,
        *,
        warmup_limit: int = DEFAULT_RECENT_BARS_LIMIT,
    ) -> None:
        self._store = store
        self._clock = clock
        self._warmup_limit = warmup_limit
        self._alerts_by_id: dict[str, _ActiveAlert] = {}
        self._tick_symbols: set[str] = set()
        self._price_index: dict[str, _PriceIndex] = {}
        self._last_tick_price: dict[str, int] = {}
        self._bar_symbols: set[str] = set()
        self._bar_alerts: dict[str, list[_ActiveAlert]] = {}
        self._banks: dict[str, IndicatorBank] = {}
        self._registered_keys: dict[str, set[str]] = {}
        self._recent_bars: dict[str, deque[BarInput]] = {}
        self._last_closed_ms: dict[str, int] = {}

    def load(self) -> None:
        """Load all active 1m alerts and warm up indicator banks from recent 1m bars."""
        self._alerts_by_id.clear()
        self._tick_symbols.clear()
        self._price_index.clear()
        self._last_tick_price.clear()
        self._bar_symbols.clear()
        self._bar_alerts.clear()
        self._banks.clear()
        self._registered_keys.clear()
        self._recent_bars.clear()
        self._last_closed_ms.clear()

        rows = self._store.load_active(TIMEFRAME_1M)
        bar_symbols: list[str] = []
        for row in rows:
            if row.status != "active" or row.timeframe != TIMEFRAME_1M:
                continue
            active = self._make_active(row)
            self._alerts_by_id[row.id] = active
            if row.tick_price:
                self._add_to_price_index(active)
            else:
                if row.symbol not in self._bar_alerts:
                    bar_symbols.append(row.symbol)
                self._bar_alerts.setdefault(row.symbol, []).append(active)
                self._bar_symbols.add(row.symbol)

        if bar_symbols:
            bars_by_sym = self._store.load_recent_bars_1m(bar_symbols, limit=self._warmup_limit)
            for sym in bar_symbols:
                self._init_symbol_bank(sym, bars_by_sym.get(sym, ()))

    def apply_change(self, alert_id: str, op: str) -> None:
        """Apply a live CRUD change from `alerts:changed` (`upsert` or `delete`)."""
        self._remove_alert(alert_id)
        if op == "delete":
            return
        row = self._store.load_one(alert_id)
        if row is None or row.status != "active" or row.timeframe != TIMEFRAME_1M:
            return
        active = self._make_active(row)
        self._alerts_by_id[row.id] = active
        if row.tick_price:
            self._add_to_price_index(active)
            return

        sym = row.symbol
        is_new_symbol = sym not in self._bar_symbols
        self._bar_alerts.setdefault(sym, []).append(active)
        self._bar_symbols.add(sym)
        if is_new_symbol:
            bars = self._store.load_recent_bars_1m([sym], limit=self._warmup_limit).get(sym, ())
            self._init_symbol_bank(sym, bars)
        else:
            needed = {indicator_key(p) for p in _extract_indicators(row.condition)}
            if not needed.issubset(self._registered_keys.get(sym, set())):
                self._init_symbol_bank(sym, list(self._recent_bars.get(sym, ())))

    def on_tick(self, symbol: str, price: int, ts_ms: int) -> list[Firing]:
        """Evaluate tick-price alerts for `symbol` using bisect over crossed thresholds."""
        if symbol not in self._tick_symbols:
            return []

        prev = self._last_tick_price.get(symbol)
        if prev == price:
            return []
        self._last_tick_price[symbol] = price
        index = self._price_index[symbol]

        if prev is not None:
            if price > prev:
                thresholds = index.gte_thresholds
                if not thresholds:
                    return []
                lo = bisect_right(thresholds, prev)
                hi = bisect_right(thresholds, price)
                if lo >= hi:
                    return []
                candidates = index.gte_alerts[lo:hi]
            else:
                thresholds = index.lte_thresholds
                if not thresholds:
                    return []
                lo = bisect_left(thresholds, price)
                hi = bisect_left(thresholds, prev)
                if lo >= hi:
                    return []
                candidates = index.lte_alerts[lo:hi]
        else:
            candidates = []
            if index.gte_thresholds:
                hi = bisect_right(index.gte_thresholds, price)
                if hi > 0:
                    candidates.extend(index.gte_alerts[:hi])
            if index.lte_thresholds:
                lo = bisect_left(index.lte_thresholds, price)
                if lo < len(index.lte_alerts):
                    candidates.extend(index.lte_alerts[lo:])
            if not candidates:
                return []

        now_ms = _to_ms(self._clock.now())
        trading_date = self._clock.trading_date()
        bar_ts_ms = (ts_ms // MINUTE_MS) * MINUTE_MS
        firings: list[Firing] = []
        for active in candidates:
            if active.expires_at_ms <= now_ms:
                continue
            if not may_fire(
                active.state, bar_ts_ms=bar_ts_ms, now_ms=now_ms, trading_date=trading_date
            ):
                continue
            payload: dict[str, object] = {
                "alertId": active.row.id,
                "symbol": symbol,
                "timeframe": active.row.timeframe,
                "price": price,
                "barTs": bar_ts_ms,
            }
            if active.row.note is not None:
                payload["note"] = active.row.note
            firings.append(
                Firing(
                    alert_id=active.row.id,
                    user_id=active.row.user_id,
                    symbol=symbol,
                    bar_ts_ms=bar_ts_ms,
                    payload=payload,
                    fires_once=active.row.mode == "once",
                )
            )
        return firings

    def on_bar_closed(self, symbol: str, bar: BarInput) -> list[Firing]:
        """Advance indicator streams and evaluate non-tick-price 1m alerts on bar close."""
        if symbol not in self._bar_symbols:
            return []

        last_closed = self._last_closed_ms.get(symbol)
        if last_closed is not None and bar.start_ms <= last_closed:
            return []
        self._last_closed_ms[symbol] = bar.start_ms

        history = self._recent_bars[symbol]
        previous = history[-1] if history else None
        bank = self._banks[symbol]
        bank.push(bar)
        history.append(bar)

        now_ms = _to_ms(self._clock.now())
        trading_date = self._clock.trading_date()
        snapshot = SeriesSnapshot.from_bar(bank, bar, previous)
        firings: list[Firing] = []
        for active in self._bar_alerts[symbol]:
            if active.expires_at_ms <= now_ms:
                continue
            if not may_fire(
                active.state, bar_ts_ms=bar.start_ms, now_ms=now_ms, trading_date=trading_date
            ):
                continue
            if not active.compiled or not all(c.evaluate(snapshot) for c in active.compiled):
                continue
            payload: dict[str, object] = {
                "alertId": active.row.id,
                "symbol": symbol,
                "timeframe": active.row.timeframe,
                "close": bar.close,
                "volume": bar.volume,
                "barTs": bar.start_ms,
            }
            if active.row.note is not None:
                payload["note"] = active.row.note
            firings.append(
                Firing(
                    alert_id=active.row.id,
                    user_id=active.row.user_id,
                    symbol=symbol,
                    bar_ts_ms=bar.start_ms,
                    payload=payload,
                    fires_once=active.row.mode == "once",
                )
            )
        return firings

    def commit_firing(self, firing: Firing) -> str | None:
        """Persist `firing` via the store and update in-memory state only after commit."""
        active = self._alerts_by_id.get(firing.alert_id)
        if active is None:
            return None
        now = self._clock.now()
        now_ms = _to_ms(now)
        trading_date = self._clock.trading_date()
        if not may_fire(
            active.state,
            bar_ts_ms=firing.bar_ts_ms,
            now_ms=now_ms,
            trading_date=trading_date,
        ):
            return None
        notif_id = self._store.record_firing(firing, now=now, fires_once=firing.fires_once)
        self.mark_fired(firing, now_ms=now_ms, trading_date=trading_date)
        return notif_id

    def mark_fired(
        self,
        firing: Firing,
        *,
        now_ms: int | None = None,
        trading_date: datetime.date | None = None,
    ) -> None:
        """Update in-memory firing state (and evict `once` alerts from active indexes)."""
        active = self._alerts_by_id.get(firing.alert_id)
        if active is None:
            return
        if firing.fires_once:
            self._remove_alert(firing.alert_id)
            return
        effective_now = _to_ms(self._clock.now()) if now_ms is None else now_ms
        effective_date = self._clock.trading_date() if trading_date is None else trading_date
        active.state = replace(
            active.state,
            last_fired_at_ms=effective_now,
            last_fired_bar_ts_ms=firing.bar_ts_ms,
            last_fired_trading_date=effective_date,
        )

    def _make_active(self, row: AlertRow) -> _ActiveAlert:
        tick_op: str | None = None
        tick_threshold: float | None = None
        compiled: tuple[_CompiledClause, ...] = ()
        if row.tick_price:
            tick_op, tick_threshold = _extract_tick_price_spec(row.condition)
        else:
            compiled = _compile_condition(row.condition)
        return _ActiveAlert(
            row=row,
            state=_to_alert_state(row),
            expires_at_ms=_to_ms(row.expires_at),
            tick_op=tick_op,
            tick_threshold=tick_threshold,
            compiled=compiled,
        )

    def _add_to_price_index(self, active: _ActiveAlert) -> None:
        sym = active.row.symbol
        index = self._price_index.setdefault(sym, _PriceIndex.empty())
        index.add(active)
        self._tick_symbols.add(sym)

    def _init_symbol_bank(self, sym: str, bars: list[BarInput] | tuple[BarInput, ...]) -> None:
        bank = IndicatorBank()
        keys: set[str] = set()
        for active in self._bar_alerts.get(sym, ()):
            for params in _extract_indicators(active.row.condition):
                keys.add(bank.register(params))
        history: deque[BarInput] = deque(maxlen=self._warmup_limit)
        last_closed: int | None = None
        for bar in bars:
            bank.push(bar)
            history.append(bar)
            last_closed = bar.start_ms
        self._banks[sym] = bank
        self._registered_keys[sym] = keys
        self._recent_bars[sym] = history
        if last_closed is not None:
            self._last_closed_ms[sym] = last_closed

    def _remove_alert(self, alert_id: str) -> None:
        existing = self._alerts_by_id.pop(alert_id, None)
        if existing is None:
            return
        sym = existing.row.symbol
        if existing.row.tick_price:
            index = self._price_index.get(sym)
            if index is not None:
                index.remove(alert_id)
                if index.is_empty():
                    del self._price_index[sym]
                    self._tick_symbols.discard(sym)
                    self._last_tick_price.pop(sym, None)
            return

        alerts = self._bar_alerts.get(sym)
        if alerts is not None:
            self._bar_alerts[sym] = [a for a in alerts if a.row.id != alert_id]
            if not self._bar_alerts[sym]:
                del self._bar_alerts[sym]
                self._bar_symbols.discard(sym)
                self._banks.pop(sym, None)
                self._registered_keys.pop(sym, None)
                self._recent_bars.pop(sym, None)
                self._last_closed_ms.pop(sym, None)
