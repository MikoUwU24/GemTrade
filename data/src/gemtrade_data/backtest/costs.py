"""Transaction cost model for backtests (BR-101, shared rounding with trading-core)."""

from __future__ import annotations

import datetime
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

BPS_DENOMINATOR = 10_000


def ceil_bps(value: int | float, bps: int) -> int:
    """Compute ceil(value * bps / 10_000), matching @gemtrade/trading-core `ceilBps`."""
    if bps < 0:
        raise ValueError(f"bps must be non-negative (got {bps})")
    if isinstance(value, int):
        if value < 0:
            raise ValueError(f"value must be non-negative (got {value})")
        return (value * bps + BPS_DENOMINATOR - 1) // BPS_DENOMINATOR
    if not math.isfinite(value) or value < 0.0:
        raise ValueError(f"value must be a non-negative finite number (got {value})")
    scaled_int = round(value)
    if math.isclose(value, scaled_int, rel_tol=0.0, abs_tol=1e-9):
        return (scaled_int * bps + BPS_DENOMINATOR - 1) // BPS_DENOMINATOR
    return math.ceil((value * bps) / BPS_DENOMINATOR)


def _read_bps(params: Mapping[str, object], camel_key: str, snake_key: str) -> int:
    raw = params.get(camel_key, params.get(snake_key))
    if isinstance(raw, bool) or not isinstance(raw, int):
        raise ValueError(f"Expected integer {camel_key!r} in fee rule params, got {raw!r}")
    if raw < 0:
        raise ValueError(f"{camel_key!r} must be non-negative, got {raw}")
    return raw


@dataclass(frozen=True, slots=True)
class CostModel:
    """Fee and sell-tax calculator in basis points."""

    trade_fee_bps: int
    sell_tax_bps: int

    @classmethod
    def from_rule_set(cls, params: Mapping[str, object]) -> CostModel:
        """Build a CostModel from `market_rule_sets.params` (scope='FEES')."""
        return cls(
            trade_fee_bps=_read_bps(params, "tradeFeeBps", "trade_fee_bps"),
            sell_tax_bps=_read_bps(params, "sellTaxBps", "sell_tax_bps"),
        )

    def trade_fee(self, value: int | float) -> int:
        return ceil_bps(value, self.trade_fee_bps)

    def sell_tax(self, value: int | float) -> int:
        return ceil_bps(value, self.sell_tax_bps)

    def for_date(self, _trade_date: datetime.date) -> CostModel:
        return self


@dataclass(frozen=True, slots=True)
class DatedCostSchedule:
    """Date-versioned `market_rule_sets` (scope='FEES') lookup."""

    entries: tuple[tuple[datetime.date, CostModel], ...]

    @classmethod
    def from_rows(
        cls, rows: Sequence[tuple[datetime.date, Mapping[str, object]]]
    ) -> DatedCostSchedule:
        if not rows:
            raise ValueError("DatedCostSchedule requires at least one FEES rule row")
        parsed = sorted(
            ((effective_from, CostModel.from_rule_set(params)) for effective_from, params in rows),
            key=lambda item: item[0],
        )
        return cls(entries=tuple(parsed))

    def for_date(self, trade_date: datetime.date) -> CostModel:
        chosen: CostModel | None = None
        for effective_from, model in self.entries:
            if effective_from <= trade_date:
                chosen = model
            else:
                break
        if chosen is None:
            raise ValueError(f"No FEES rule effective on or before {trade_date.isoformat()}")
        return chosen
