import json
from pathlib import Path
from typing import Any

import pytest

from gemtrade_data.contracts import INDICATOR_OUTPUTS
from gemtrade_data.indicators.compute import OhlcvSeries, compute_indicator, warmup_bars

FIXTURE_DIR = Path(__file__).resolve().parents[2] / "packages/contracts/fixtures/indicators"
EXPECTED_FIXTURE_FILES = 8
REL_TOL = 1e-6


def _load_cases() -> list[tuple[str, dict[str, Any]]]:
    return [
        (path.stem, case)
        for path in sorted(FIXTURE_DIR.glob("*.json"))
        for case in json.loads(path.read_text(encoding="utf-8"))["cases"]
    ]


def test_fixture_directory_has_all_indicators() -> None:
    assert len(list(FIXTURE_DIR.glob("*.json"))) == EXPECTED_FIXTURE_FILES


def _to_series(raw: dict[str, list[float]]) -> OhlcvSeries:
    close = raw.get("close", [])
    return OhlcvSeries(
        close=close,
        high=raw.get("high", close),
        low=raw.get("low", close),
        volume=raw.get("volume", close),
    )


@pytest.mark.parametrize(
    ("indicator_id", "case"), _load_cases(), ids=lambda v: v if isinstance(v, str) else v["name"]
)
def test_matches_golden(indicator_id: str, case: dict[str, Any]) -> None:
    params = case["params"]
    actual = compute_indicator(indicator_id, params, _to_series(case["input"]))
    assert set(actual) == set(INDICATOR_OUTPUTS[indicator_id]) == set(case["expected"])
    for name, expected_values in case["expected"].items():
        assert len(actual[name]) == len(expected_values)
        for got, want in zip(actual[name], expected_values, strict=True):
            if want is None:
                assert got is None
            else:
                assert got is not None
                assert abs(got - want) <= REL_TOL * max(1.0, abs(want))
    assert warmup_bars(indicator_id, params) == case["warmupBars"]
