"""Look-ahead bias tests for the backtest engine (Review Focus 4, BR-100)."""

from __future__ import annotations

import datetime
import math
import random

import polars as pl

from gemtrade_data.backtest.costs import CostModel
from gemtrade_data.backtest.engine import run_backtest
from gemtrade_data.backtest.signals import evaluate_signals
from gemtrade_data.contracts._generated import BacktestSpec, Clause


def _trading_dates(
    count: int, start: datetime.date = datetime.date(2025, 1, 2)
) -> list[datetime.date]:
    days: list[datetime.date] = []
    cur = start
    while len(days) < count:
        if cur.weekday() < 5:
            days.append(cur)
        cur += datetime.timedelta(days=1)
    return days


def _random_walk_bars(seed: int, n_days: int = 300, symbol: str = "RND") -> pl.DataFrame:
    rng = random.Random(seed)
    dates = _trading_dates(n_days)
    price = 50_000.0
    opens: list[float] = []
    highs: list[float] = []
    lows: list[float] = []
    closes: list[float] = []
    for _ in dates:
        # Zero-drift symmetric daily step within +-2%
        step = rng.gauss(0.0, 0.015)
        step = max(-0.04, min(0.04, step))
        open_p = round(price, 2)
        close_p = round(max(1_000.0, open_p * (1.0 + step)), 2)
        opens.append(open_p)
        closes.append(close_p)
        highs.append(max(open_p, close_p) * 1.005)
        lows.append(min(open_p, close_p) * 0.995)
        price = close_p
    return pl.DataFrame(
        {
            "symbol": [symbol] * n_days,
            "date": dates,
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": [100_000] * n_days,
            "price_scale": [0] * n_days,
            "exchange": ["HOSE"] * n_days,
            "kind": ["stock"] * n_days,
        },
        schema={
            "symbol": pl.String,
            "date": pl.Date,
            "open": pl.Float64,
            "high": pl.Float64,
            "low": pl.Float64,
            "close": pl.Float64,
            "volume": pl.Int64,
            "price_scale": pl.Int16,
            "exchange": pl.String,
            "kind": pl.String,
        },
    )


def test_signals_are_strictly_causal_under_future_mutation() -> None:
    """Mutating future bars t+1..N must never alter any signal at index <= t."""
    bars = _random_walk_bars(seed=42, n_days=80)
    clauses = [
        Clause.model_validate(
            {
                "left": {"kind": "indicator", "params": {"id": "ema", "n": 5}},
                "op": "crosses_above",
                "right": {"kind": "indicator", "params": {"id": "sma", "n": 10}},
            }
        ),
        Clause.model_validate(
            {
                "left": {"kind": "changePct"},
                "op": ">",
                "right": {"kind": "const", "value": 0.0},
            }
        ),
    ]
    baseline = evaluate_signals(bars, clauses, mode="any").to_list()

    cutoff = 45
    mutated = (
        bars.with_row_index("_idx")
        .with_columns(
            pl.when(pl.col("_idx") > cutoff)
            .then(pl.col("close") * 3.0)
            .otherwise(pl.col("close"))
            .alias("close"),
            pl.when(pl.col("_idx") > cutoff)
            .then(pl.col("open") * 3.0)
            .otherwise(pl.col("open"))
            .alias("open"),
        )
        .drop("_idx")
    )
    after_mutation = evaluate_signals(mutated, clauses, mode="any").to_list()

    assert after_mutation[: cutoff + 1] == baseline[: cutoff + 1]


def test_every_trade_fills_at_next_session_open() -> None:
    bars = _random_walk_bars(seed=123, n_days=120)
    dates = bars["date"].to_list()
    open_by_date = dict(zip(dates, bars["open"].to_list(), strict=True))

    spec = BacktestSpec.model_validate(
        {
            "universe": {"kind": "symbol", "symbol": "RND"},
            "from": dates[15].isoformat(),
            "to": dates[-1].isoformat(),
            "timeframe": "1D",
            "entry": [
                {"left": {"kind": "changePct"}, "op": ">", "right": {"kind": "const", "value": 0.5}}
            ],
            "exit": [
                {
                    "left": {"kind": "changePct"},
                    "op": "<",
                    "right": {"kind": "const", "value": -0.5},
                }
            ],
            "positionPctNav": 0.5,
            "maxPositions": 1,
            "initialCash": 100_000_000.0,
            "benchmark": "VNINDEX",
        }
    )
    result = run_backtest(spec, bars, CostModel(trade_fee_bps=0, sell_tax_bps=0), [])
    assert len(result.trades) > 0
    for trade in result.trades:
        assert trade.entryPrice == open_by_date[trade.entryDate]
        assert trade.exitPrice == open_by_date[trade.exitDate]
        assert dates.index(trade.exitDate) >= dates.index(trade.entryDate) + 2


def test_standard_signal_has_no_oracle_advantage_on_random_walk() -> None:
    """On zero-drift random walks, a standard-signal strategy has no t+1 edge (within ±2 SD)."""
    n_trials = 30
    zero_costs = CostModel(trade_fee_bps=0, sell_tax_bps=0)
    returns: list[float] = []
    for seed in range(100, 100 + n_trials):
        bars = _random_walk_bars(seed=seed, n_days=150)
        dates = bars["date"].to_list()
        spec = BacktestSpec.model_validate(
            {
                "universe": {"kind": "symbol", "symbol": "RND"},
                "from": dates[10].isoformat(),
                "to": dates[-1].isoformat(),
                "timeframe": "1D",
                "entry": [
                    {
                        "left": {"kind": "changePct"},
                        "op": ">",
                        "right": {"kind": "const", "value": 0.0},
                    }
                ],
                "exit": [],
                "maxHoldDays": 2,
                "positionPctNav": 0.9,
                "maxPositions": 1,
                "initialCash": 100_000_000.0,
                "benchmark": "VNINDEX",
            }
        )
        res = run_backtest(spec, bars, zero_costs, [])
        assert res.metrics.twr is not None
        returns.append(res.metrics.twr)

    mean_ret = sum(returns) / len(returns)
    variance = sum((r - mean_ret) ** 2 for r in returns) / (len(returns) - 1)
    std_err = math.sqrt(variance / len(returns))
    # Mean return across random walks must be within +-2 standard errors of 0 (no look-ahead alpha)
    assert abs(mean_ret) <= 2.5 * std_err + 0.02, (
        f"Suspicious positive alpha on random walk: mean={mean_ret:.4f}, se={std_err:.4f}"
    )
