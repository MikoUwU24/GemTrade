"""BR-24: history_bars matches the fixture shared with indicators-ts historyBars."""

import json
from pathlib import Path
from typing import Any

import pytest

from gemtrade_data.indicators.compute import history_bars

REPO_ROOT = Path(__file__).resolve().parents[2]
FIXTURE = REPO_ROOT / "packages/contracts/fixtures/history-bars/cases.json"


def _cases() -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]
    return cases


@pytest.mark.parametrize("case", _cases(), ids=lambda case: json.dumps(case["params"]))
def test_history_bars_matches_shared_fixture(case: dict[str, Any]) -> None:
    params = {key: float(value) for key, value in case["params"].items() if key != "id"}
    assert history_bars(case["params"]["id"], params) == case["historyBars"]
