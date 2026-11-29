from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import talib

FIXTURES_DIR = (
    Path(__file__).resolve().parents[2] / "packages" / "contracts" / "fixtures" / "indicators"
)
TOLERANCE = 1e-6


@dataclass(frozen=True)
class KnownDifference:
    reason: str


KNOWN_DIFFERENCES: dict[str, KnownDifference] = {
    "macd.warmup": KnownDifference(
        reason=(
            "Our MACD seeds fast EMA at fast-1 and outputs macd at slow-1; "
            "TA-Lib seeds at slow-1 and outputs from slow+signal-2, converging exponentially."
        ),
    ),
    "stochastic.warmup": KnownDifference(
        reason=(
            "Our %K starts d-1 bars earlier than TA-Lib STOCH, "
            "which withholds %K until %D is ready."
        ),
    ),
    "stochastic.flat_zero_range": KnownDifference(
        reason=(
            "On zero-range flat series, our stochastic returns 50.0 (neutral) "
            "while TA-Lib returns 0.0."
        ),
    ),
    "atr.warmup": KnownDifference(
        reason=(
            "Our ATR includes bar 0 (H-L) and seeds at n-1; "
            "TA-Lib skips bar 0 and seeds at n, converging exponentially."
        ),
    ),
}

# First index compared, per golden case (macd.warmup / atr.warmup). The exponential
# convergence depends on the data, so each case carries its own bound; every bound must be
# tight (the series still differ at compare_from - 1), so a stale entry fails the test.
MACD_COMPARE_FROM: dict[str, int] = {
    "tiny-hand": 3,
    "flat-12-26-9": 33,
    "flat-5-13-4": 15,
    "short-12-26-9": 0,
    "short-5-13-4": 0,
    "synthetic-400-12-26-9": 110,
    "synthetic-400-5-13-4": 45,
    "long-vnd-12-26-9": 140,
    "long-vnd-5-13-4": 58,
}
ATR_COMPARE_FROM: dict[str, int] = {
    "tiny-hand": 3,
    "flat-14": 14,
    "flat-7": 7,
    "short-14": 0,
    "short-7": 0,
    "synthetic-400-14": 161,
    "synthetic-400-7": 81,
    "long-vnd-14": 243,
    "long-vnd-7": 121,
}


def _stochastic_k_compare_from(params: dict[str, int], length: int) -> int:
    """stochastic.warmup: TA-Lib's first %K is at k + smooth + d - 3."""
    return min(params["k"] + params["smooth"] + params["d"] - 3, length)


def _load_cases(filename: str) -> list[dict[str, Any]]:
    data = json.loads((FIXTURES_DIR / filename).read_text(encoding="utf-8"))
    return list(data["cases"])


def _values_close(our_val: float | None, their_val: Any) -> bool:
    is_nan = isinstance(their_val, float) and math.isnan(their_val)
    if our_val is None or is_nan:
        return our_val is None and is_nan
    return abs(our_val - float(their_val)) <= TOLERANCE


def _assert_series_close(
    indicator: str,
    case_name: str,
    ours: list[float | None],
    theirs: np.ndarray[Any, Any],
    *,
    compare_from: int = 0,
) -> None:
    for idx in range(compare_from, len(ours)):
        our_val = ours[idx]
        their_val = theirs[idx]
        if not _values_close(our_val, their_val):
            raise AssertionError(
                f"{indicator} case {case_name} index {idx}: ours {our_val} vs TA-Lib {their_val}"
            )


def _differs_at(
    ours_and_theirs: list[tuple[list[float | None], np.ndarray[Any, Any]]], idx: int
) -> bool:
    return any(not _values_close(ours[idx], theirs[idx]) for ours, theirs in ours_and_theirs)


def _assert_bound_is_tight(
    entry: str,
    case_name: str,
    series: list[tuple[list[float | None], np.ndarray[Any, Any]]],
    compare_from: int,
) -> None:
    if compare_from > 0:
        assert _differs_at(series, compare_from - 1), (
            f"{entry} bound for case {case_name} is stale: the series already agree at index "
            f"{compare_from - 1}; lower its compare_from"
        )


def test_sma_matches_talib() -> None:
    for case in _load_cases("sma.json"):
        close = np.array(case["input"]["close"], dtype=float)
        theirs = talib.SMA(close, timeperiod=case["params"]["n"])
        _assert_series_close("sma", case["name"], case["expected"]["value"], theirs)


def test_ema_matches_talib() -> None:
    for case in _load_cases("ema.json"):
        close = np.array(case["input"]["close"], dtype=float)
        theirs = talib.EMA(close, timeperiod=case["params"]["n"])
        _assert_series_close("ema", case["name"], case["expected"]["value"], theirs)


def test_rsi_matches_talib() -> None:
    for case in _load_cases("rsi.json"):
        close = np.array(case["input"]["close"], dtype=float)
        theirs = talib.RSI(close, timeperiod=case["params"]["n"])
        _assert_series_close("rsi", case["name"], case["expected"]["value"], theirs)


def test_macd_matches_talib() -> None:
    cases = _load_cases("macd.json")
    assert {case["name"] for case in cases} == set(MACD_COMPARE_FROM)
    for case in cases:
        close = np.array(case["input"]["close"], dtype=float)
        p = case["params"]
        macd, signal, hist = talib.MACD(
            close, fastperiod=p["fast"], slowperiod=p["slow"], signalperiod=p["signal"]
        )
        cf = MACD_COMPARE_FROM[case["name"]]
        series = [
            (case["expected"]["macd"], macd),
            (case["expected"]["signal"], signal),
            (case["expected"]["hist"], hist),
        ]
        for label, (ours, theirs) in zip(("macd", "signal", "hist"), series, strict=True):
            _assert_series_close(f"macd.{label}", case["name"], ours, theirs, compare_from=cf)
        _assert_bound_is_tight("macd.warmup", case["name"], series, cf)


def test_bollinger_matches_talib() -> None:
    for case in _load_cases("bollinger.json"):
        close = np.array(case["input"]["close"], dtype=float)
        p = case["params"]
        upper, middle, lower = talib.BBANDS(
            close, timeperiod=p["n"], nbdevup=p["k"], nbdevdn=p["k"], matype=0
        )
        _assert_series_close("bollinger.upper", case["name"], case["expected"]["upper"], upper)
        _assert_series_close("bollinger.middle", case["name"], case["expected"]["middle"], middle)
        _assert_series_close("bollinger.lower", case["name"], case["expected"]["lower"], lower)


def test_stochastic_matches_talib() -> None:
    for case in _load_cases("stochastic.json"):
        high = np.array(case["input"]["high"], dtype=float)
        low = np.array(case["input"]["low"], dtype=float)
        close = np.array(case["input"]["close"], dtype=float)
        p = case["params"]
        k, d = talib.STOCH(
            high,
            low,
            close,
            fastk_period=p["k"],
            slowk_period=p["smooth"],
            slowk_matype=0,
            slowd_period=p["d"],
            slowd_matype=0,
        )
        if case["name"].startswith("flat-"):
            # stochastic.flat_zero_range: 50.0 vs 0.0 wherever both are defined.
            assert all(
                not _values_close(ours, theirs)
                for ours, theirs in zip(case["expected"]["k"], k, strict=True)
                if ours is not None
            ), f"stochastic.flat_zero_range is stale for case {case['name']}"
            continue
        k_cf = _stochastic_k_compare_from(p, len(close))
        _assert_series_close(
            "stochastic.k", case["name"], case["expected"]["k"], k, compare_from=k_cf
        )
        _assert_series_close("stochastic.d", case["name"], case["expected"]["d"], d)
        if k_cf < len(close):
            _assert_bound_is_tight(
                "stochastic.warmup", case["name"], [(case["expected"]["k"], k)], k_cf
            )


def test_atr_matches_talib() -> None:
    cases = _load_cases("atr.json")
    assert {case["name"] for case in cases} == set(ATR_COMPARE_FROM)
    for case in cases:
        high = np.array(case["input"]["high"], dtype=float)
        low = np.array(case["input"]["low"], dtype=float)
        close = np.array(case["input"]["close"], dtype=float)
        theirs = talib.ATR(high, low, close, timeperiod=case["params"]["n"])
        cf = ATR_COMPARE_FROM[case["name"]]
        _assert_series_close(
            "atr", case["name"], case["expected"]["value"], theirs, compare_from=cf
        )
        _assert_bound_is_tight(
            "atr.warmup", case["name"], [(case["expected"]["value"], theirs)], cf
        )


def test_volume_ma_matches_talib() -> None:
    for case in _load_cases("volumeMa.json"):
        volume = np.array(case["input"]["volume"], dtype=float)
        theirs = talib.SMA(volume, timeperiod=case["params"]["n"])
        _assert_series_close("volumeMa", case["name"], case["expected"]["value"], theirs)


def test_known_differences_documented() -> None:
    note = (
        Path(__file__).resolve().parents[2]
        / "docs"
        / "superpowers"
        / "notes"
        / "p3-talib-crosscheck.md"
    )
    text = note.read_text(encoding="utf-8")
    for key, diff in KNOWN_DIFFERENCES.items():
        assert diff.reason.strip()
        assert f"## {key}" in text
