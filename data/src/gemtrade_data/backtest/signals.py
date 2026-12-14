"""Vectorized per-symbol signal evaluation for backtests (matches alerts/evaluator.py)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Literal

import polars as pl

from gemtrade_data.contracts._generated import (
    AtrParams,
    BollingerParams,
    ChangePctOperand,
    Clause,
    ConstOperand,
    EmaParams,
    IndicatorOperand,
    IndicatorParams,
    MacdParams,
    Operand,
    PriceOperand,
    RsiParams,
    SmaParams,
    StochasticParams,
    VolumeMaParams,
    VolumeOperand,
)
from gemtrade_data.indicators.compute import (
    OhlcvSeries,
    compute_indicator,
    history_bars,
    warmup_bars,
)

PERCENT_SCALE = 100.0
_SINGLE_OUTPUT_IDS = frozenset({"sma", "ema", "rsi", "volumeMa", "atr"})


def _indicator_key(params: IndicatorParams) -> str:
    return json.dumps(params.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))


def _indicator_id_and_params(params: IndicatorParams) -> tuple[str, dict[str, float]]:
    spec = params.root
    match spec:
        case SmaParams(n=n):
            return "sma", {"n": float(n)}
        case EmaParams(n=n):
            return "ema", {"n": float(n)}
        case RsiParams(n=n):
            return "rsi", {"n": float(n)}
        case VolumeMaParams(n=n):
            return "volumeMa", {"n": float(n)}
        case AtrParams(n=n):
            return "atr", {"n": float(n)}
        case MacdParams(fast=fast, slow=slow, signal=signal):
            return "macd", {"fast": float(fast), "slow": float(slow), "signal": float(signal)}
        case BollingerParams(n=n, k=k):
            return "bollinger", {"n": float(n), "k": float(k)}
        case StochasticParams(k=k, smooth=smooth, d=d):
            return "stochastic", {"k": float(k), "smooth": float(smooth), "d": float(d)}


def _output_name(indicator_id: str, output: str | None) -> str:
    if output is not None:
        return output
    if indicator_id in _SINGLE_OUTPUT_IDS:
        return "value"
    raise ValueError(f"Multi-output indicator {indicator_id!r} requires an explicit output name")


def _indicator_col_name(params: IndicatorParams, output: str | None) -> str:
    indicator_id, _ = _indicator_id_and_params(params)
    resolved = _output_name(indicator_id, output)
    return f"__ind_{_indicator_key(params)}_{resolved}"


def _collect_indicator_specs(clauses: Sequence[Clause]) -> dict[str, IndicatorParams]:
    specs: dict[str, IndicatorParams] = {}
    for clause in clauses:
        for operand in (clause.left, clause.right):
            if isinstance(operand.root, IndicatorOperand):
                key = _indicator_key(operand.root.params)
                specs[key] = operand.root.params
    return specs


def required_warmup_bars(clauses: Sequence[Clause]) -> int:
    """Pre-start bars the backtest loads so every clause's indicator equals its full-history value
    (the one the chart and screener show, BR-24) from the first bar of the window."""
    max_warmup = 1
    for params in _collect_indicator_specs(clauses).values():
        indicator_id, param_map = _indicator_id_and_params(params)
        max_warmup = max(max_warmup, history_bars(indicator_id, param_map) + 1)
    return max_warmup


def _operand_expr(operand: Operand) -> pl.Expr:
    match operand.root:
        case PriceOperand():
            return pl.col("close")
        case VolumeOperand():
            return pl.col("volume").cast(pl.Float64)
        case ChangePctOperand():
            return pl.col("__change_pct")
        case IndicatorOperand(params=params, output=output):
            return pl.col(_indicator_col_name(params, output))
        case ConstOperand(value=value):
            return pl.lit(float(value), dtype=pl.Float64)


def _clause_expr(clause: Clause) -> pl.Expr:
    left = _operand_expr(clause.left)
    right = _operand_expr(clause.right)
    op = clause.op.value

    if op == ">":
        cond = left > right
    elif op == "<":
        cond = left < right
    elif op == ">=":
        cond = left >= right
    elif op == "<=":
        cond = left <= right
    elif op == "crosses_above":
        prev_left = left.shift(1).over("symbol")
        prev_right = right.shift(1).over("symbol")
        cond = (prev_left <= prev_right) & (left > right)
    elif op == "crosses_below":
        prev_left = left.shift(1).over("symbol")
        prev_right = right.shift(1).over("symbol")
        cond = (prev_left >= prev_right) & (left < right)
    else:
        raise ValueError(f"Unsupported signal operator: {op!r}")

    return cond.fill_null(False)


def _enrich_symbol_indicators(
    group: pl.DataFrame,
    specs: dict[str, IndicatorParams],
) -> pl.DataFrame:
    series = OhlcvSeries(
        close=group["close"].to_list(),
        high=group["high"].to_list(),
        low=group["low"].to_list(),
        volume=[float(v) for v in group["volume"].to_list()],
    )
    new_cols: list[pl.Series] = []
    for params in specs.values():
        indicator_id, param_map = _indicator_id_and_params(params)
        warmup = warmup_bars(indicator_id, param_map)
        outputs = compute_indicator(indicator_id, param_map, series)
        for out_name, values in outputs.items():
            masked = [None if idx < warmup - 1 else val for idx, val in enumerate(values)]
            col_name = f"__ind_{_indicator_key(params)}_{out_name}"
            new_cols.append(pl.Series(col_name, masked, dtype=pl.Float64))
    return group.with_columns(new_cols) if new_cols else group


def evaluate_signals(
    bars: pl.DataFrame,
    clauses: Sequence[Clause],
    mode: Literal["all", "any"],
) -> pl.Series:
    """Evaluate backtest clauses across all bars; return a bool Series aligned to `bars`."""
    if bars.is_empty() or not clauses:
        return pl.Series("signal", [False] * bars.height, dtype=pl.Boolean)

    indexed = bars.with_row_index("__row_idx").sort(["symbol", "date"])
    specs = _collect_indicator_specs(clauses)

    if specs:
        groups = [
            _enrich_symbol_indicators(group, specs)
            for group in indexed.partition_by("symbol", maintain_order=True)
        ]
        enriched = pl.concat(groups)
    else:
        enriched = indexed

    prev_close = pl.col("close").shift(1).over("symbol")
    enriched = enriched.with_columns(
        pl.when(prev_close.is_not_null() & (prev_close > 0.0))
        .then((pl.col("close") - prev_close) / prev_close * PERCENT_SCALE)
        .otherwise(None)
        .alias("__change_pct")
    )

    clause_exprs = [_clause_expr(clause) for clause in clauses]
    combined = pl.all_horizontal(clause_exprs) if mode == "all" else pl.any_horizontal(clause_exprs)

    result_df = enriched.select(pl.col("__row_idx"), combined.alias("signal")).sort("__row_idx")
    return result_df["signal"]
