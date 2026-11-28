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
    compare_from: int
    reason: str


KNOWN_DIFFERENCES: dict[str, KnownDifference] = {
    "macd.warmup": KnownDifference(
        compare_from=140,
        reason=(
            "Our MACD seeds fast EMA at fast-1 and outputs macd at slow-1; "
            "TA-Lib seeds at slow-1 and outputs from slow+signal-2, converging exponentially."
        ),
    ),
    "stochastic.warmup": KnownDifference(
        compare_from=17,
        reason=(
            "Our %K starts d-1 bars earlier than TA-Lib STOCH, "
            "which withholds %K until %D is ready."
        ),
    ),
    "stochastic.flat_zero_range": KnownDifference(
        compare_from=60,
        reason=(
            "On zero-range flat series, our stochastic returns 50.0 (neutral) "
            "while TA-Lib returns 0.0."
        ),
    ),
    "atr.warmup": KnownDifference(
        compare_from=243,
        reason=(
            "Our ATR includes bar 0 (H-L) and seeds at n-1; "
            "TA-Lib skips bar 0 and seeds at n, converging exponentially."
        ),
    ),
}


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
) -> bool:
    saw_early_diff = False
    for idx in range(min(compare_from, len(ours))):
        if not _values_close(ours[idx], theirs[idx]):
            saw_early_diff = True
            break
    for idx in range(compare_from, len(ours)):
        our_val = ours[idx]
        their_val = theirs[idx]
        if not _values_close(our_val, their_val):
            raise AssertionError(
                f"{indicator} case {case_name} index {idx}: ours {our_val} vs TA-Lib {their_val}"
            )
    return saw_early_diff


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
    cf = KNOWN_DIFFERENCES["macd.warmup"].compare_from
    saw_diff = False
    for case in _load_cases("macd.json"):
        close = np.array(case["input"]["close"], dtype=float)
        p = case["params"]
        macd, signal, hist = talib.MACD(
            close, fastperiod=p["fast"], slowperiod=p["slow"], signalperiod=p["signal"]
        )
        case_cf = min(cf, len(close))
        saw_diff |= _assert_series_close(
            "macd.macd", case["name"], case["expected"]["macd"], macd, compare_from=case_cf
        )
        saw_diff |= _assert_series_close(
            "macd.signal", case["name"], case["expected"]["signal"], signal, compare_from=case_cf
        )
        saw_diff |= _assert_series_close(
            "macd.hist", case["name"], case["expected"]["hist"], hist, compare_from=case_cf
        )
    assert saw_diff, "macd.warmup entry is stale: no differences found before compare_from"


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
    warmup_cf = KNOWN_DIFFERENCES["stochastic.warmup"].compare_from
    flat_cf = KNOWN_DIFFERENCES["stochastic.flat_zero_range"].compare_from
    saw_warmup_diff = False
    saw_flat_diff = False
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
        is_flat = case["name"].startswith("flat-")
        k_cf = flat_cf if is_flat else min(warmup_cf, len(close))
        d_cf = flat_cf if is_flat else 0
        k_diff = _assert_series_close(
            "stochastic.k", case["name"], case["expected"]["k"], k, compare_from=k_cf
        )
        d_diff = _assert_series_close(
            "stochastic.d", case["name"], case["expected"]["d"], d, compare_from=d_cf
        )
        if is_flat:
            saw_flat_diff |= k_diff or d_diff
        else:
            saw_warmup_diff |= k_diff
    assert saw_warmup_diff, "stochastic.warmup entry is stale"
    assert saw_flat_diff, "stochastic.flat_zero_range entry is stale"


def test_atr_matches_talib() -> None:
    cf = KNOWN_DIFFERENCES["atr.warmup"].compare_from
    saw_diff = False
    for case in _load_cases("atr.json"):
        high = np.array(case["input"]["high"], dtype=float)
        low = np.array(case["input"]["low"], dtype=float)
        close = np.array(case["input"]["close"], dtype=float)
        theirs = talib.ATR(high, low, close, timeperiod=case["params"]["n"])
        case_cf = min(cf, len(close))
        saw_diff |= _assert_series_close(
            "atr", case["name"], case["expected"]["value"], theirs, compare_from=case_cf
        )
    assert saw_diff, "atr.warmup entry is stale"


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
