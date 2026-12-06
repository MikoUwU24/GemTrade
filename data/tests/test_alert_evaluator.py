"""Unit tests for the pure alert condition evaluator and indicator bank."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from gemtrade_data.alerts.evaluator import (
    SeriesSnapshot,
    evaluate_condition,
    evaluate_tick_price,
)
from gemtrade_data.alerts.indicator_bank import IndicatorBank
from gemtrade_data.alerts.model import BarInput
from gemtrade_data.contracts._generated import (
    AlertOperator,
    Clause,
    Condition,
    IndicatorParams,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
RSI_FIXTURE = REPO_ROOT / "packages" / "contracts" / "fixtures" / "indicators" / "rsi.json"


def _bar(
    start_ms: int,
    close: int,
    *,
    open_: int | None = None,
    high: int | None = None,
    low: int | None = None,
    volume: int = 10_000,
    reference: int | None = None,
) -> BarInput:
    return BarInput(
        start_ms=start_ms,
        open=close if open_ is None else open_,
        high=close if high is None else high,
        low=close if low is None else low,
        close=close,
        volume=volume,
        reference=reference,
    )


def _condition(*clauses: dict[str, Any]) -> Condition:
    return Condition.model_validate({"all": list(clauses)})


class TestCrossesOperators:
    @pytest.mark.parametrize(
        ("prev_price", "cur_price", "expected"),
        [
            (44_000, 44_600, True),  # strictly below -> above
            (44_500, 44_600, True),  # prev equal -> above (BR-62: prev <= and cur >)
            (44_500, 44_500, False),  # prev equal -> still equal
            (44_600, 44_700, False),  # prev already above -> false
            (44_600, 44_400, False),  # moved downward -> false
            (None, 44_600, False),  # missing prev -> false
        ],
    )
    def test_crosses_above_is_true_only_when_prev_lte_and_cur_gt(
        self,
        prev_price: int | None,
        cur_price: int,
        expected: bool,
    ) -> None:
        cond = _condition(
            {
                "left": {"kind": "price"},
                "op": "crosses_above",
                "right": {"kind": "const", "value": 44_500.0},
            }
        )
        bank = IndicatorBank()
        prev_bar = None if prev_price is None else _bar(1_000, prev_price)
        cur_bar = _bar(2_000, cur_price)
        if prev_bar is not None:
            bank.push(prev_bar)
        bank.push(cur_bar)

        assert evaluate_condition(cond, bank, cur_bar, prev_bar) is expected

    @pytest.mark.parametrize(
        ("prev_price", "cur_price", "expected"),
        [
            (45_000, 44_400, True),  # strictly above -> below
            (44_500, 44_400, True),  # prev equal -> below (BR-62: prev >= and cur <)
            (44_500, 44_500, False),  # prev equal -> still equal
            (44_400, 44_300, False),  # prev already below -> false
            (44_400, 44_600, False),  # moved upward -> false
            (None, 44_400, False),  # missing prev -> false
        ],
    )
    def test_crosses_below_mirrors_crosses_above(
        self,
        prev_price: int | None,
        cur_price: int,
        expected: bool,
    ) -> None:
        cond = _condition(
            {
                "left": {"kind": "price"},
                "op": "crosses_below",
                "right": {"kind": "const", "value": 44_500.0},
            }
        )
        bank = IndicatorBank()
        prev_bar = None if prev_price is None else _bar(1_000, prev_price)
        cur_bar = _bar(2_000, cur_price)
        if prev_bar is not None:
            bank.push(prev_bar)
        bank.push(cur_bar)

        assert evaluate_condition(cond, bank, cur_bar, prev_bar) is expected


class TestWarmupSuppression:
    @pytest.mark.parametrize(
        "op",
        ["<", ">", "<=", ">=", "crosses_above", "crosses_below"],
    )
    def test_warmup_values_never_satisfy_a_clause(self, op: str) -> None:
        rsi_params = IndicatorParams.model_validate({"id": "rsi", "n": 14})
        bank = IndicatorBank()
        key = bank.register(rsi_params)

        cond = _condition(
            {
                "left": {"kind": "indicator", "params": {"id": "rsi", "n": 14}},
                "op": op,
                "right": {"kind": "const", "value": 50.0},
            }
        )

        # Feed 10 bars (well below RSI(14) warmup of 42 bars and raw seed of 15).
        prev: BarInput | None = None
        for idx in range(10):
            cur = _bar(idx * 60_000, 44_500 - idx * 500)
            bank.push(cur)
            assert bank.value(key, None) is None
            assert evaluate_condition(cond, bank, cur, prev) is False
            prev = cur

    def test_rsi_warmup_mask_extends_to_br25_window(self) -> None:
        """Even after bar 15 when raw RSI(14) is defined, bars < 42 remain masked (BR-25)."""
        rsi_params = IndicatorParams.model_validate({"id": "rsi", "n": 14})
        bank = IndicatorBank()
        key = bank.register(rsi_params)
        cond = _condition(
            {
                "left": {"kind": "indicator", "params": {"id": "rsi", "n": 14}},
                "op": "<",
                "right": {"kind": "const", "value": 30.0},
            }
        )

        prev: BarInput | None = None
        # Steeply falling closes: raw RSI would be 0.0 at bar 15, but BR-25 masks until bar 42.
        for idx in range(41):
            cur = _bar(idx * 60_000, 100_000 - idx * 1_000)
            bank.push(cur)
            assert bank.value(key, None) is None
            assert evaluate_condition(cond, bank, cur, prev) is False
            prev = cur

        # Bar 42 (index 41) completes warmup: RSI is 0.0 < 30.0 -> True.
        bar_42 = _bar(41 * 60_000, 100_000 - 41 * 1_000)
        bank.push(bar_42)
        assert bank.value(key, None) == pytest.approx(0.0)
        assert evaluate_condition(cond, bank, bar_42, prev) is True


class TestRsiReferenceParity:
    def test_rsi_14_lt_30_matches_reference_fixture(self) -> None:
        fixture = json.loads(RSI_FIXTURE.read_text(encoding="utf-8"))
        case = next(c for c in fixture["cases"] if c["name"] == "synthetic-400-14")
        closes: list[float] = case["input"]["close"]
        expected_values: list[float | None] = case["expected"]["value"]
        warmup_bars: int = case["warmupBars"]

        # Scale fixture closes to scaled ints (x10000 preserves all 4 decimal places;
        # RSI is scale-invariant since gains and losses scale linearly).
        scaled_closes = [round(c * 10_000) for c in closes]

        rsi_params = IndicatorParams.model_validate({"id": "rsi", "n": 14})
        bank = IndicatorBank()
        key = bank.register(rsi_params)
        cond = _condition(
            {
                "left": {"kind": "indicator", "params": {"id": "rsi", "n": 14}},
                "op": "<",
                "right": {"kind": "const", "value": 30.0},
            }
        )

        prev: BarInput | None = None
        fired_indices: list[int] = []
        expected_fired_indices: list[int] = []

        for idx, close_int in enumerate(scaled_closes):
            cur = _bar(idx * 60_000, close_int)
            bank.push(cur)
            result = evaluate_condition(cond, bank, cur, prev)
            ref_val = expected_values[idx]

            if idx < warmup_bars - 1:
                assert bank.value(key, None) is None
                assert result is False
            else:
                assert ref_val is not None
                assert bank.value(key, None) == pytest.approx(ref_val, abs=1e-6)
                ref_lt_30 = ref_val < 30.0
                assert result is ref_lt_30
                if ref_lt_30:
                    expected_fired_indices.append(idx)
            if result:
                fired_indices.append(idx)
            prev = cur

        assert len(expected_fired_indices) > 0
        assert fired_indices == expected_fired_indices


class TestMultiClauseAndChangePct:
    @pytest.mark.parametrize(
        ("close", "volume", "expected"),
        [
            (46_725, 200_000, True),  # all 3 true
            (44_400, 200_000, False),  # price fails
            (46_725, 50_000, False),  # volume fails
            (45_000, 200_000, False),  # changePct (1.12%) fails >= 5.0
        ],
    )
    def test_three_clauses_are_and_ed(self, close: int, volume: int, expected: bool) -> None:
        cond = _condition(
            {"left": {"kind": "price"}, "op": ">=", "right": {"kind": "const", "value": 44_500.0}},
            {
                "left": {"kind": "volume"},
                "op": ">",
                "right": {"kind": "const", "value": 100_000.0},
            },
            {
                "left": {"kind": "changePct"},
                "op": ">=",
                "right": {"kind": "const", "value": 5.0},
            },
        )
        bank = IndicatorBank()
        bar = _bar(60_000, close, volume=volume, reference=44_500)
        bank.push(bar)

        assert evaluate_condition(cond, bank, bar, None) is expected

    @pytest.mark.parametrize(
        ("reference", "close", "threshold", "expected"),
        [
            (44_500, 46_725, 5.0, True),  # exactly +5.0%
            (44_500, 46_724, 5.0, False),  # slightly below +5.0%
            (None, 46_725, 0.0, False),  # ref None -> None -> False
            (0, 46_725, 0.0, False),  # ref 0 -> None -> False
        ],
    )
    def test_change_pct_uses_reference_price(
        self,
        reference: int | None,
        close: int,
        threshold: float,
        expected: bool,
    ) -> None:
        cond = _condition(
            {
                "left": {"kind": "changePct"},
                "op": ">=",
                "right": {"kind": "const", "value": threshold},
            }
        )
        bank = IndicatorBank()
        bar = _bar(60_000, close, reference=reference)
        bank.push(bar)

        snapshot = SeriesSnapshot.from_bar(bank, bar, None)
        if reference == 44_500 and close == 46_725:
            assert snapshot.current_change_pct == pytest.approx(5.0)
        elif reference in (None, 0):
            assert snapshot.current_change_pct is None

        assert evaluate_condition(cond, bank, bar, None) is expected


class TestIndicatorBankScaledIntsAndOutputs:
    def test_sma_and_bollinger_stay_in_scaled_ints(self) -> None:
        sma_params = IndicatorParams.model_validate({"id": "sma", "n": 3})
        bb_params = IndicatorParams.model_validate({"id": "bollinger", "n": 5, "k": 2.0})
        bank = IndicatorBank()
        sma_key = bank.register(sma_params)
        bb_key = bank.register(bb_params)
        # Re-registering returns the same key without resetting state.
        assert bank.register(sma_params) == sma_key

        closes = [44_000, 44_500, 45_000, 45_500, 46_000]
        for idx, px in enumerate(closes):
            bank.push(_bar(idx * 60_000, px))

        # Last 3 closes: (45000 + 45500 + 46000) / 3 = 45500.0
        assert bank.value(sma_key, None) == pytest.approx(45_500.0)
        assert bank.previous(sma_key, "value") == pytest.approx(45_000.0)
        # Bollinger middle of 5 closes = 45000.0
        assert bank.value(bb_key, "middle") == pytest.approx(45_000.0)
        upper = bank.value(bb_key, "upper")
        lower = bank.value(bb_key, "lower")
        assert upper is not None and upper > 45_000.0
        assert lower is not None and lower < 45_000.0

    def test_price_crosses_above_sma_indicator(self) -> None:
        sma_params = IndicatorParams.model_validate({"id": "sma", "n": 2})
        bank = IndicatorBank()
        bank.register(sma_params)
        cond = _condition(
            {
                "left": {"kind": "price"},
                "op": "crosses_above",
                "right": {"kind": "indicator", "params": {"id": "sma", "n": 2}},
            }
        )

        # Bar 0: close 13_000 (VN30F 1.300,0) -> SMA(2) warmup None
        b0 = _bar(1_000, 13_000)
        bank.push(b0)
        assert evaluate_condition(cond, bank, b0, None) is False

        # Bar 1: close 13_000 -> SMA(2)=13_000, prev SMA None -> False
        b1 = _bar(2_000, 13_000)
        bank.push(b1)
        assert evaluate_condition(cond, bank, b1, b0) is False

        # Bar 2: prev price 13_000 <= prev SMA 13_000, cur price 13_020 > cur SMA 13_010 -> True
        b2 = _bar(3_000, 13_020)
        bank.push(b2)
        assert evaluate_condition(cond, bank, b2, b1) is True

    def test_multi_output_and_all_stream_types_work_after_warmup(self) -> None:
        bank = IndicatorBank()
        ema_key = bank.register(IndicatorParams.model_validate({"id": "ema", "n": 2}))
        vma_key = bank.register(IndicatorParams.model_validate({"id": "volumeMa", "n": 2}))
        atr_key = bank.register(IndicatorParams.model_validate({"id": "atr", "n": 2}))
        macd_key = bank.register(
            IndicatorParams.model_validate({"id": "macd", "fast": 2, "slow": 3, "signal": 2})
        )
        stoch_key = bank.register(
            IndicatorParams.model_validate({"id": "stochastic", "k": 5, "smooth": 1, "d": 1})
        )

        # Feed 15 bars (>= max warmup: MACD 3*3+2 = 11, ATR/EMA 3*2 = 6, Stoch 5+1+1-2 = 5).
        for idx in range(15):
            base = 44_000 + idx * 100
            bank.push(
                _bar(
                    idx * 60_000,
                    base,
                    open_=base - 50,
                    high=base + 150,
                    low=base - 150,
                    volume=1_000 + idx * 100,
                )
            )

        assert bank.value(ema_key, None) is not None
        assert bank.value(vma_key, None) is not None
        assert bank.value(atr_key, None) is not None
        assert bank.value(macd_key, "macd") is not None
        assert bank.value(macd_key, "signal") is not None
        assert bank.value(macd_key, "hist") is not None
        assert bank.value(stoch_key, "k") is not None
        assert bank.value(stoch_key, "d") is not None

        with pytest.raises(ValueError, match="explicit output"):
            bank.value(macd_key, None)
        with pytest.raises(ValueError, match="Unknown indicator output"):
            bank.value(macd_key, "bogus")


class TestEvaluateTickPrice:
    @pytest.mark.parametrize(
        ("op", "threshold", "tick_price", "expected"),
        [
            (">=", 44_500.0, 44_450, False),
            (">=", 44_500.0, 44_500, True),
            (">=", 44_500.0, 44_550, True),
            ("<=", 13_000.0, 13_010, False),
            ("<=", 13_000.0, 13_000, True),
            ("<=", 13_000.0, 12_990, True),
        ],
    )
    def test_price_gte_and_lte_const_on_ticks(
        self,
        op: str,
        threshold: float,
        tick_price: int,
        expected: bool,
    ) -> None:
        cond = _condition(
            {
                "left": {"kind": "price"},
                "op": op,
                "right": {"kind": "const", "value": threshold},
            }
        )
        assert evaluate_tick_price(cond, tick_price) is expected

    def test_rejects_non_tick_price_condition(self) -> None:
        cond = Condition(
            all=[
                Clause.model_validate(
                    {
                        "left": {"kind": "price"},
                        "op": AlertOperator.crosses_above.value,
                        "right": {"kind": "const", "value": 44_500.0},
                    }
                )
            ]
        )
        with pytest.raises(ValueError, match="tick-price"):
            evaluate_tick_price(cond, 44_500)
