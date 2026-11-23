import pytest
from pydantic import ValidationError

from gemtrade_data.contracts import (
    INDICATOR_OUTPUTS,
    IndicatorParams,
    load_indicator_catalog,
)

INDICATOR_IDS = ["sma", "ema", "rsi", "macd", "bollinger", "stochastic", "atr", "volumeMa"]


def test_catalog_loads_all_ids() -> None:
    assert [spec.id for spec in load_indicator_catalog()] == INDICATOR_IDS


def test_catalog_defaults_follow_business_spec() -> None:
    by_id = {spec.id: spec for spec in load_indicator_catalog()}
    sma_periods = [params.model_dump()["n"] for params in by_id["sma"].defaults]
    assert sma_periods == [20, 50, 200]
    assert by_id["bollinger"].defaults[0].model_dump() == {"id": "bollinger", "n": 20, "k": 2}


def test_generated_model_accepts_in_range() -> None:
    assert IndicatorParams.model_validate({"id": "sma", "n": 20}).model_dump() == {
        "id": "sma",
        "n": 20,
    }


@pytest.mark.parametrize(
    "params",
    [
        {"id": "sma", "n": 1},
        {"id": "rsi", "n": 14.5},
        {"id": "bollinger", "n": 20, "k": 3.5},
        {"id": "sma", "n": 20, "k": 2},
        {"id": "unknown", "n": 20},
    ],
)
def test_generated_model_rejects_out_of_range(params: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        IndicatorParams.model_validate(params)


def test_indicator_outputs() -> None:
    assert INDICATOR_OUTPUTS["sma"] == ("value",)
    assert INDICATOR_OUTPUTS["macd"] == ("macd", "signal", "hist")
    assert INDICATOR_OUTPUTS["bollinger"] == ("upper", "middle", "lower")
    assert INDICATOR_OUTPUTS["stochastic"] == ("k", "d")
    assert set(INDICATOR_OUTPUTS) == set(INDICATOR_IDS)
