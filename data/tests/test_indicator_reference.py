import pytest

from gemtrade_data.indicators.reference import (
    ref_atr,
    ref_bollinger,
    ref_ema,
    ref_macd,
    ref_rsi,
    ref_sma,
    ref_stochastic,
    ref_volume_ma,
    ref_warmup_bars,
)


def test_sma_hand_computed() -> None:
    assert ref_sma([1, 2, 3, 4, 5], 3) == [None, None, 2, 3, 4]


def test_sma_short_series_is_all_null() -> None:
    assert ref_sma([1, 2], 5) == [None, None]


def test_sma_rejects_period_below_one() -> None:
    with pytest.raises(ValueError, match="period"):
        ref_sma([1, 2], 0)


def test_ema_hand_computed() -> None:
    assert ref_ema([1, 2, 3, 4, 5], 3) == [None, None, 2, 3, 4]


def test_rsi_hand_computed() -> None:
    assert ref_rsi([1, 2, 3, 2], 2) == [None, None, 100, 50]


def test_rsi_flat_series_is_fifty() -> None:
    assert ref_rsi([5, 5, 5, 5], 2) == [None, None, 50, 50]


def test_atr_hand_computed() -> None:
    result = ref_atr(high=[2, 3, 4], low=[1, 2, 2], close=[1.5, 2.5, 3], n=2)
    assert result == [None, 1.25, 1.625]


def test_bollinger_hand_computed() -> None:
    result = ref_bollinger([1, 2, 3], 3, 2)
    assert result["upper"][2] == pytest.approx(3.632993161855452, abs=1e-12)
    assert result["middle"][2] == pytest.approx(2, abs=1e-12)
    assert result["lower"][2] == pytest.approx(0.367006838144548, abs=1e-12)
    assert result["upper"][:2] == [None, None]


def test_stochastic_hand_computed() -> None:
    result = ref_stochastic(high=[2, 3, 4], low=[1, 2, 2], close=[1.5, 2.5, 3], k=2, smooth=1, d=2)
    assert result["k"] == [None, 75, 50]
    assert result["d"] == [None, None, 62.5]


def test_stochastic_flat_series_is_fifty() -> None:
    flat = [10.0] * 10
    result = ref_stochastic(flat, flat, flat, k=3, smooth=2, d=2)
    first = 3 + 2 - 2
    assert result["k"][:first] == [None] * first
    assert result["k"][first:] == [50.0] * (10 - first)


def test_macd_hand_computed() -> None:
    result = ref_macd([1, 2, 3, 4, 5], 2, 3, 2)
    assert result["macd"] == [None, None, 0.5, 0.5, 0.5]
    assert result["signal"] == [None, None, None, 0.5, 0.5]
    assert result["hist"] == [None, None, None, 0, 0]


def test_volume_ma_hand_computed() -> None:
    assert ref_volume_ma([10, 20, 30], 2) == [None, 15, 25]


@pytest.mark.parametrize(
    ("indicator_id", "params", "expected"),
    [
        ("sma", {"n": 20}, 20),
        ("ema", {"n": 12}, 36),
        ("rsi", {"n": 14}, 42),
        ("macd", {"fast": 12, "slow": 26, "signal": 9}, 87),
        ("bollinger", {"n": 20, "k": 2}, 20),
        ("stochastic", {"k": 14, "smooth": 3, "d": 3}, 18),
        ("atr", {"n": 14}, 42),
        ("volumeMa", {"n": 20}, 20),
    ],
)
def test_warmup_bars(indicator_id: str, params: dict[str, float], expected: int) -> None:
    assert ref_warmup_bars(indicator_id, params) == expected
