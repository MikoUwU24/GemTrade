"""Golden and edge-case tests for BR-90 performance metrics (shared fixtures with TS)."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import pytest

from gemtrade_data.backtest.metrics import (
    MIN_BETA_SESSIONS,
    BenchmarkPoint,
    NavPoint,
    PerformanceMetrics,
    compute_metrics,
    daily_returns,
)

TOLERANCE = 1e-12
REPO_ROOT = Path(__file__).resolve().parents[2]
FIXTURES_DIR = REPO_ROOT / "packages" / "trading-core" / "fixtures" / "metrics"


def _load_fixtures() -> list[dict[str, Any]]:
    paths = sorted(FIXTURES_DIR.glob("*.json"))
    return [json.loads(path.read_text(encoding="utf-8")) for path in paths]


def _assert_close_or_none(actual: float | None, expected: float | None) -> None:
    if expected is None:
        assert actual is None
        return
    assert actual is not None
    assert math.isclose(actual, expected, rel_tol=0.0, abs_tol=TOLERANCE)


def test_loads_at_least_four_golden_fixtures() -> None:
    assert len(_load_fixtures()) >= 4


@pytest.mark.parametrize("fixture", _load_fixtures(), ids=lambda item: str(item["name"]))
def test_golden_fixtures(fixture: dict[str, Any]) -> None:
    points = [
        NavPoint(date=row["date"], nav=float(row["nav"]), net_flow=float(row["netFlow"]))
        for row in fixture["points"]
    ]
    benchmark = [
        BenchmarkPoint(date=row["date"], close=float(row["close"])) for row in fixture["benchmark"]
    ]

    returns = daily_returns(points)
    expected_returns: list[float] = fixture["expectedDailyReturns"]
    assert len(returns) == len(expected_returns)
    for actual, expected in zip(returns, expected_returns, strict=True):
        assert math.isclose(actual, expected, rel_tol=0.0, abs_tol=TOLERANCE)

    metrics = compute_metrics(
        points=points,
        benchmark=benchmark,
        risk_free_annual=float(fixture["riskFreeAnnual"]),
    )
    assert isinstance(metrics, PerformanceMetrics)

    exp = fixture["expected"]
    _assert_close_or_none(metrics.twr, exp["twr"])
    _assert_close_or_none(metrics.max_drawdown, exp["maxDrawdown"])
    _assert_close_or_none(metrics.volatility, exp["volatility"])
    _assert_close_or_none(metrics.sharpe, exp["sharpe"])
    _assert_close_or_none(metrics.beta, exp["beta"])
    _assert_close_or_none(metrics.alpha, exp["alpha"])


def test_empty_and_single_point_series() -> None:
    expected = PerformanceMetrics(
        twr=None,
        max_drawdown=None,
        volatility=None,
        sharpe=None,
        beta=None,
        alpha=None,
    )
    assert daily_returns([]) == []
    assert daily_returns([NavPoint(date="2030-01-01", nav=1000.0, net_flow=0.0)]) == []
    assert compute_metrics([], [], 0.05) == expected
    assert (
        compute_metrics(
            [NavPoint(date="2030-01-01", nav=1000.0, net_flow=0.0)],
            [BenchmarkPoint(date="2030-01-01", close=1000.0)],
            0.05,
        )
        == expected
    )


def test_zero_volatility_and_zero_benchmark_variance() -> None:
    points = [
        NavPoint(date=f"2030-06-{idx:02d}", nav=1000.0, net_flow=0.0)
        for idx in range(1, MIN_BETA_SESSIONS + 2)
    ]
    benchmark = [BenchmarkPoint(date=p.date, close=1000.0) for p in points]
    metrics = compute_metrics(points, benchmark, 0.05)
    assert metrics.twr == 0.0
    assert metrics.max_drawdown == 0.0
    assert metrics.volatility == 0.0
    assert metrics.sharpe is None
    assert metrics.beta is None
    assert metrics.alpha == 0.0


def test_beta_exact_twenty_session_boundary() -> None:
    def build(return_count: int) -> tuple[list[NavPoint], list[BenchmarkPoint]]:
        nav = 1000.0
        close = 1000.0
        pts = [NavPoint(date="2030-05-00", nav=nav, net_flow=0.0)]
        bm = [BenchmarkPoint(date="2030-05-00", close=close)]
        for idx in range(1, return_count + 1):
            nav *= 1.01 if idx % 2 == 1 else 1.02
            close *= 1.005 if idx % 2 == 1 else 1.01
            date = f"2030-05-{idx:02d}"
            pts.append(NavPoint(date=date, nav=nav, net_flow=0.0))
            bm.append(BenchmarkPoint(date=date, close=close))
        return pts, bm

    pts19, bm19 = build(MIN_BETA_SESSIONS - 1)
    assert compute_metrics(pts19, bm19, 0.05).beta is None

    pts20, bm20 = build(MIN_BETA_SESSIONS)
    _assert_close_or_none(compute_metrics(pts20, bm20, 0.05).beta, 2.0)


def test_invalid_inputs_raise_value_error() -> None:
    with pytest.raises(ValueError):
        daily_returns(
            [
                NavPoint(date="2030-01-01", nav=0.0, net_flow=0.0),
                NavPoint(date="2030-01-02", nav=1000.0, net_flow=0.0),
            ]
        )
    with pytest.raises(ValueError):
        compute_metrics(
            [
                NavPoint(date="2030-01-01", nav=1000.0, net_flow=0.0),
                NavPoint(date="2030-01-02", nav=1100.0, net_flow=0.0),
            ],
            [
                BenchmarkPoint(date="2030-01-01", close=0.0),
                BenchmarkPoint(date="2030-01-02", close=1050.0),
            ],
            0.05,
        )
    with pytest.raises(ValueError):
        compute_metrics(
            [
                NavPoint(date="2030-01-01", nav=1000.0, net_flow=0.0),
                NavPoint(date="2030-01-02", nav=1100.0, net_flow=0.0),
            ],
            [],
            math.nan,
        )
