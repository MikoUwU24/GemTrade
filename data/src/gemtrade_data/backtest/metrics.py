"""BR-90 performance metrics (Python counterpart to @gemtrade/trading-core/metrics)."""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

TRADING_DAYS_PER_YEAR = 250
MIN_BETA_SESSIONS = 20
_MIN_POINTS_FOR_RETURN = 2
_MIN_RETURNS_FOR_STD = 2


@dataclass(frozen=True, slots=True)
class NavPoint:
    date: str
    nav: float
    net_flow: float


@dataclass(frozen=True, slots=True)
class BenchmarkPoint:
    date: str
    close: float


@dataclass(frozen=True, slots=True)
class PerformanceMetrics:
    twr: float | None
    max_drawdown: float | None
    volatility: float | None
    sharpe: float | None
    beta: float | None
    alpha: float | None


def _assert_finite(value: float, label: str) -> None:
    if not math.isfinite(value):
        raise ValueError(f"{label} must be a finite number (got {value})")


def _assert_positive(value: float, label: str) -> None:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"{label} must be a positive finite number (got {value})")


def daily_returns(points: Sequence[NavPoint]) -> list[float]:
    """Compute BR-90 daily time-weighted returns: r_t = (nav_t - net_flow_t) / nav_{t-1} - 1."""
    if len(points) < _MIN_POINTS_FOR_RETURN:
        return []
    returns: list[float] = []
    for index in range(1, len(points)):
        previous = points[index - 1]
        current = points[index]
        _assert_positive(previous.nav, f"nav[{index - 1}]")
        _assert_finite(current.nav, f"nav[{index}]")
        _assert_finite(current.net_flow, f"net_flow[{index}]")
        returns.append((current.nav - current.net_flow) / previous.nav - 1.0)
    return returns


def _compute_wealth_metrics(returns: Sequence[float]) -> tuple[float, float]:
    wealth = 1.0
    peak = 1.0
    max_drawdown = 0.0
    for period_return in returns:
        wealth *= 1.0 + period_return
        if wealth > peak:
            peak = wealth
        if peak > 0.0:
            drawdown = (peak - wealth) / peak
            if drawdown > max_drawdown:
                max_drawdown = drawdown
    return wealth - 1.0, max_drawdown


def _index_benchmark(
    benchmark: Sequence[BenchmarkPoint],
) -> tuple[dict[str, float], dict[str, float]]:
    close_by_date: dict[str, float] = {}
    return_by_date: dict[str, float] = {}
    for index, current in enumerate(benchmark):
        _assert_positive(current.close, f"benchmark.close[{index}]")
        close_by_date[current.date] = current.close
        if index > 0:
            previous = benchmark[index - 1]
            return_by_date[current.date] = current.close / previous.close - 1.0
    return close_by_date, return_by_date


def _compute_benchmark_total_return(
    points: Sequence[NavPoint],
    close_by_date: dict[str, float],
) -> float | None:
    first_close: float | None = None
    last_close: float | None = None
    common_count = 0
    for point in points:
        close = close_by_date.get(point.date)
        if close is not None:
            if first_close is None:
                first_close = close
            last_close = close
            common_count += 1
    if common_count < _MIN_POINTS_FOR_RETURN or first_close is None or last_close is None:
        return None
    return last_close / first_close - 1.0


def _compute_beta(
    points: Sequence[NavPoint],
    portfolio_returns: Sequence[float],
    benchmark_return_by_date: dict[str, float],
) -> float | None:
    paired_portfolio: list[float] = []
    paired_benchmark: list[float] = []
    for index in range(1, len(points)):
        benchmark_return = benchmark_return_by_date.get(points[index].date)
        if benchmark_return is not None:
            paired_portfolio.append(portfolio_returns[index - 1])
            paired_benchmark.append(benchmark_return)
    if len(paired_portfolio) < MIN_BETA_SESSIONS:
        return None
    mean_portfolio = sum(paired_portfolio) / len(paired_portfolio)
    mean_benchmark = sum(paired_benchmark) / len(paired_benchmark)
    covariance_sum = 0.0
    benchmark_variance_sum = 0.0
    for port_ret, bench_ret in zip(paired_portfolio, paired_benchmark, strict=True):
        bench_dev = bench_ret - mean_benchmark
        covariance_sum += (port_ret - mean_portfolio) * bench_dev
        benchmark_variance_sum += bench_dev * bench_dev
    if benchmark_variance_sum == 0.0:
        return None
    return covariance_sum / benchmark_variance_sum


def compute_metrics(
    points: Sequence[NavPoint],
    benchmark: Sequence[BenchmarkPoint],
    risk_free_annual: float,
) -> PerformanceMetrics:
    """Compute BR-90 performance metrics (currency-agnostic)."""
    _assert_finite(risk_free_annual, "risk_free_annual")
    close_by_date, return_by_date = _index_benchmark(benchmark)
    returns = daily_returns(points)
    if not returns:
        return PerformanceMetrics(
            twr=None,
            max_drawdown=None,
            volatility=None,
            sharpe=None,
            beta=None,
            alpha=None,
        )

    twr, max_drawdown = _compute_wealth_metrics(returns)
    sqrt_trading_days = math.sqrt(TRADING_DAYS_PER_YEAR)

    volatility: float | None = None
    sharpe: float | None = None
    if len(returns) >= _MIN_RETURNS_FOR_STD:
        mean_return = sum(returns) / len(returns)
        variance = sum((value - mean_return) ** 2 for value in returns) / (len(returns) - 1)
        daily_std = math.sqrt(variance)
        volatility = daily_std * sqrt_trading_days
        if daily_std > 0.0:
            daily_risk_free = risk_free_annual / TRADING_DAYS_PER_YEAR
            sharpe = ((mean_return - daily_risk_free) / daily_std) * sqrt_trading_days

    benchmark_total_return = _compute_benchmark_total_return(points, close_by_date)
    alpha = None if benchmark_total_return is None else twr - benchmark_total_return
    beta = _compute_beta(points, returns, return_by_date)

    return PerformanceMetrics(
        twr=twr,
        max_drawdown=max_drawdown,
        volatility=volatility,
        sharpe=sharpe,
        beta=beta,
        alpha=alpha,
    )
