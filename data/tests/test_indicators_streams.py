import pytest

from gemtrade_data.contracts import INDICATOR_OUTPUTS
from gemtrade_data.indicators import reference
from gemtrade_data.indicators.compute import OhlcvSeries, compute_indicator, warmup_bars
from gemtrade_data.indicators.streams import Bollinger, Macd, Sma, Stochastic

SYNTHETIC_CANDLES = 400
REL_TOL = 1e-6

PARAMS: dict[str, dict[str, float]] = {
    "sma": {"n": 20},
    "ema": {"n": 12},
    "rsi": {"n": 14},
    "macd": {"fast": 12, "slow": 26, "signal": 9},
    "bollinger": {"n": 20, "k": 2},
    "stochastic": {"k": 14, "smooth": 3, "d": 3},
    "atr": {"n": 14},
    "volumeMa": {"n": 20},
}


def _synthetic_series() -> OhlcvSeries:
    state = 12345
    close: list[float] = []
    high: list[float] = []
    low: list[float] = []
    volume: list[float] = []
    price = 100.0
    for _ in range(SYNTHETIC_CANDLES):
        state = (state * 1103515245 + 12345) % 2**31
        step = (state / 2**31 - 0.5) * 4
        price = max(price + step, 1.0)
        close.append(price)
        high.append(price + 1 + (state % 7) / 7)
        low.append(price - 1 - (state % 5) / 5)
        volume.append(1000.0 + state % 1000)
    return OhlcvSeries(close=close, high=high, low=low, volume=volume)


def _reference_outputs(
    indicator_id: str, p: dict[str, float], s: OhlcvSeries
) -> dict[str, reference.Series]:
    match indicator_id:
        case "sma":
            return {"value": reference.ref_sma(s.close, int(p["n"]))}
        case "ema":
            return {"value": reference.ref_ema(s.close, int(p["n"]))}
        case "rsi":
            return {"value": reference.ref_rsi(s.close, int(p["n"]))}
        case "volumeMa":
            return {"value": reference.ref_volume_ma(s.volume, int(p["n"]))}
        case "atr":
            return {"value": reference.ref_atr(s.high, s.low, s.close, int(p["n"]))}
        case "macd":
            return reference.ref_macd(s.close, int(p["fast"]), int(p["slow"]), int(p["signal"]))
        case "bollinger":
            return reference.ref_bollinger(s.close, int(p["n"]), p["k"])
        case "stochastic":
            return reference.ref_stochastic(
                s.high, s.low, s.close, int(p["k"]), int(p["smooth"]), int(p["d"])
            )
    raise AssertionError(indicator_id)


def test_sma_rejects_zero_period() -> None:
    with pytest.raises(ValueError, match="period"):
        Sma(0)


def test_rejects_non_integer_period() -> None:
    with pytest.raises(ValueError, match="period"):
        Sma(2.5)  # type: ignore[arg-type]


def test_macd_and_stochastic_reject_bad_periods() -> None:
    with pytest.raises(ValueError, match="period"):
        Macd(12, 0, 9)
    with pytest.raises(ValueError, match="period"):
        Stochastic(0, 3, 3)


def test_bollinger_k_is_not_a_period() -> None:
    assert Bollinger(2, 0.5).next(1.0) is None


@pytest.mark.parametrize("indicator_id", sorted(INDICATOR_OUTPUTS))
def test_empty_series_gives_empty_outputs(indicator_id: str) -> None:
    empty = OhlcvSeries(close=[], high=[], low=[], volume=[])
    result = compute_indicator(indicator_id, PARAMS[indicator_id], empty)
    assert result == {name: [] for name in INDICATOR_OUTPUTS[indicator_id]}


def test_unknown_indicator_raises() -> None:
    with pytest.raises(ValueError, match="indicator"):
        warmup_bars("nope", {})


@pytest.mark.parametrize("indicator_id", sorted(INDICATOR_OUTPUTS))
def test_matches_reference_on_synthetic_400(indicator_id: str) -> None:
    series = _synthetic_series()
    params = PARAMS[indicator_id]
    actual = compute_indicator(indicator_id, params, series)
    expected = _reference_outputs(indicator_id, params, series)
    assert actual.keys() == expected.keys()
    for name, expected_values in expected.items():
        assert len(actual[name]) == SYNTHETIC_CANDLES
        for got, want in zip(actual[name], expected_values, strict=True):
            if want is None:
                assert got is None
            else:
                assert got is not None
                assert abs(got - want) <= REL_TOL * max(1.0, abs(want))
