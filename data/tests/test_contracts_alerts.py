import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from gemtrade_data.contracts._generated import (
    AlertMode,
    AlertOperator,
    AlertStatus,
    AlertTimeframe,
    Clause,
    Condition,
)

FIXTURE_PATH = (
    Path(__file__).resolve().parents[2]
    / "packages"
    / "contracts"
    / "fixtures"
    / "alerts"
    / "conditions.json"
)
FIXTURES: list[dict[str, object]] = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
VALID_CASES = [case for case in FIXTURES if case["valid"] is True]
SCHEMA_ERROR_CASES = [case for case in FIXTURES if case["valid"] is False and case["issues"] == []]


@pytest.mark.parametrize("case", VALID_CASES, ids=[str(c["name"]) for c in VALID_CASES])
def test_valid_fixture_parses_with_generated_condition(case: dict[str, object]) -> None:
    parsed = Condition.model_validate(case["condition"])
    assert len(parsed.all) >= 1
    assert isinstance(parsed.all[0], Clause)


@pytest.mark.parametrize(
    "case", SCHEMA_ERROR_CASES, ids=[str(c["name"]) for c in SCHEMA_ERROR_CASES]
)
def test_schema_error_fixture_rejected_by_generated_condition(case: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        Condition.model_validate(case["condition"])


def test_generated_alert_enums_match_contract() -> None:
    assert [op.value for op in AlertOperator] == [
        ">",
        "<",
        ">=",
        "<=",
        "crosses_above",
        "crosses_below",
    ]
    assert [tf.value for tf in AlertTimeframe] == ["1m", "1D"]
    assert [mode.value for mode in AlertMode] == ["once", "every_bar", "once_per_day"]
    assert [status.value for status in AlertStatus] == [
        "active",
        "paused",
        "fired",
        "expired",
        "instrument_inactive",
    ]


def test_condition_rejects_extra_fields() -> None:
    with pytest.raises(ValidationError):
        Condition.model_validate(
            {
                "all": [
                    {
                        "left": {"kind": "price", "extra": 1},
                        "op": ">=",
                        "right": {"kind": "const", "value": 44500},
                    }
                ]
            }
        )


def test_alert_change_channel_and_event_come_from_contracts() -> None:
    from gemtrade_data.contracts import ALERTS_CHANGED_CHANNEL
    from gemtrade_data.contracts._generated import AlertChangeEvent

    assert ALERTS_CHANGED_CHANNEL == "alerts:changed"
    event = AlertChangeEvent.model_validate_json(
        '{"id": "6f1c2f9e-9a4b-4c1e-8d7a-0b1e2c3d4e5f", "op": "delete"}'
    )
    assert event.op.value == "delete"
    with pytest.raises(ValidationError):
        AlertChangeEvent.model_validate_json('{"id": "a-1", "op": "upsert"}')
