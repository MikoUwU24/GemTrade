"""Pure alert condition evaluator (BR-61, BR-62)."""

from __future__ import annotations

from dataclasses import dataclass

from gemtrade_data.alerts.indicator_bank import IndicatorBank, indicator_key
from gemtrade_data.alerts.model import BarInput
from gemtrade_data.contracts._generated import (
    ChangePctOperand,
    Clause,
    Condition,
    ConstOperand,
    IndicatorOperand,
    Operand,
    PriceOperand,
    VolumeOperand,
)

PERCENT_SCALE = 100.0


def _compute_change_pct(bar: BarInput | None) -> float | None:
    if bar is None or bar.reference is None or bar.reference <= 0:
        return None
    return (bar.close - bar.reference) / bar.reference * PERCENT_SCALE


@dataclass(frozen=True, slots=True)
class SeriesSnapshot:
    """Per-bar snapshot of price, volume, changePct and indicator bank values."""

    current_price: int
    previous_price: int | None
    current_volume: int
    previous_volume: int | None
    current_change_pct: float | None
    previous_change_pct: float | None
    bank: IndicatorBank

    @classmethod
    def from_bar(
        cls,
        bank: IndicatorBank,
        current: BarInput,
        previous: BarInput | None,
    ) -> SeriesSnapshot:
        return cls(
            current_price=current.close,
            previous_price=None if previous is None else previous.close,
            current_volume=current.volume,
            previous_volume=None if previous is None else previous.volume,
            current_change_pct=_compute_change_pct(current),
            previous_change_pct=_compute_change_pct(previous),
            bank=bank,
        )

    def current_value(self, operand: Operand) -> float | None:
        match operand.root:
            case PriceOperand():
                return float(self.current_price)
            case VolumeOperand():
                return float(self.current_volume)
            case ChangePctOperand():
                return self.current_change_pct
            case IndicatorOperand(params=params, output=output):
                return self.bank.value(indicator_key(params), output)
            case ConstOperand(value=value):
                return value

    def previous_value(self, operand: Operand) -> float | None:
        match operand.root:
            case PriceOperand():
                return None if self.previous_price is None else float(self.previous_price)
            case VolumeOperand():
                return None if self.previous_volume is None else float(self.previous_volume)
            case ChangePctOperand():
                return self.previous_change_pct
            case IndicatorOperand(params=params, output=output):
                return self.bank.previous(indicator_key(params), output)
            case ConstOperand(value=value):
                return value


def _evaluate_clause(clause: Clause, snapshot: SeriesSnapshot) -> bool:
    cur_left = snapshot.current_value(clause.left)
    cur_right = snapshot.current_value(clause.right)
    if cur_left is None or cur_right is None:
        return False

    op = clause.op.value
    if op == ">":
        return cur_left > cur_right
    if op == "<":
        return cur_left < cur_right
    if op == ">=":
        return cur_left >= cur_right
    if op == "<=":
        return cur_left <= cur_right

    prev_left = snapshot.previous_value(clause.left)
    prev_right = snapshot.previous_value(clause.right)
    if prev_left is None or prev_right is None:
        return False

    if op == "crosses_above":
        return prev_left <= prev_right and cur_left > cur_right
    if op == "crosses_below":
        return prev_left >= prev_right and cur_left < cur_right

    raise ValueError(f"Unsupported alert operator: {op!r}")


def evaluate_condition(
    condition: Condition,
    bank: IndicatorBank,
    current: BarInput,
    previous: BarInput | None,
) -> bool:
    """Evaluate all AND-ed clauses of a condition against the current and previous bar."""
    if not condition.all:
        return False
    snapshot = SeriesSnapshot.from_bar(bank, current, previous)
    return all(_evaluate_clause(clause, snapshot) for clause in condition.all)


def evaluate_tick_price(condition: Condition, price: int) -> bool:
    """Evaluate a tick-price condition (`price >= const` or `price <= const`)."""
    if len(condition.all) != 1:
        raise ValueError(f"Expected single-clause tick-price condition, got {len(condition.all)}")
    clause = condition.all[0]
    left = clause.left.root
    right = clause.right.root
    op = clause.op.value
    if not isinstance(left, PriceOperand) or not isinstance(right, ConstOperand):
        raise ValueError("Expected tick-price condition with price on left and const on right")
    if op == ">=":
        return price >= right.value
    if op == "<=":
        return price <= right.value
    raise ValueError(f"Unsupported tick-price operator {op!r}; expected '>=' or '<='")
