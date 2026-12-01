"""Unit tests for the pure alert firing policy (BR-63)."""

from __future__ import annotations

from datetime import date

import pytest

from gemtrade_data.alerts.firing_policy import may_fire
from gemtrade_data.alerts.model import AlertState

BASE_TS_MS = 1_700_000_000_000
VN_DAY_1 = date(2030, 5, 14)
VN_DAY_2 = date(2030, 5, 15)


def _state(
    *,
    mode: str = "once",
    cooldown_sec: int = 300,
    status: str = "active",
    last_fired_at_ms: int | None = None,
    last_fired_bar_ts_ms: int | None = None,
    last_fired_trading_date: date | None = None,
) -> AlertState:
    return AlertState(
        id="alert-1",
        mode=mode,
        cooldown_sec=cooldown_sec,
        status=status,
        last_fired_at_ms=last_fired_at_ms,
        last_fired_bar_ts_ms=last_fired_bar_ts_ms,
        last_fired_trading_date=last_fired_trading_date,
    )


class TestOnceMode:
    @pytest.mark.parametrize(
        ("status", "expected"),
        [
            ("active", True),
            ("fired", False),
            ("paused", False),
            ("expired", False),
            ("instrument_inactive", False),
        ],
    )
    def test_once_fires_only_while_active(self, status: str, expected: bool) -> None:
        state = _state(mode="once", status=status)
        assert (
            may_fire(state, bar_ts_ms=BASE_TS_MS, now_ms=BASE_TS_MS, trading_date=VN_DAY_1)
            is expected
        )


class TestEveryBarMode:
    def test_every_bar_refuses_same_bar_and_allows_next_bar(self) -> None:
        state = _state(
            mode="every_bar",
            cooldown_sec=300,
            last_fired_at_ms=BASE_TS_MS,
            last_fired_bar_ts_ms=BASE_TS_MS,
            last_fired_trading_date=VN_DAY_1,
        )
        # Even after cooldown elapses, the same bar timestamp is refused.
        assert (
            may_fire(
                state,
                bar_ts_ms=BASE_TS_MS,
                now_ms=BASE_TS_MS + 600_000,
                trading_date=VN_DAY_1,
            )
            is False
        )
        # Different bar after cooldown is allowed.
        assert (
            may_fire(
                state,
                bar_ts_ms=BASE_TS_MS + 60_000,
                now_ms=BASE_TS_MS + 300_000,
                trading_date=VN_DAY_1,
            )
            is True
        )


class TestOncePerDayMode:
    def test_once_per_day_refuses_same_vn_date_and_allows_next_date(self) -> None:
        state = _state(
            mode="once_per_day",
            cooldown_sec=300,
            last_fired_at_ms=BASE_TS_MS,
            last_fired_bar_ts_ms=BASE_TS_MS,
            last_fired_trading_date=VN_DAY_1,
        )
        # Same VN date after cooldown -> refused.
        assert (
            may_fire(
                state,
                bar_ts_ms=BASE_TS_MS + 3_600_000,
                now_ms=BASE_TS_MS + 3_600_000,
                trading_date=VN_DAY_1,
            )
            is False
        )
        # Next VN trading date after cooldown -> allowed.
        assert (
            may_fire(
                state,
                bar_ts_ms=BASE_TS_MS + 86_400_000,
                now_ms=BASE_TS_MS + 86_400_000,
                trading_date=VN_DAY_2,
            )
            is True
        )


class TestCooldownAcrossAllModes:
    @pytest.mark.parametrize("mode", ["once", "every_bar", "once_per_day"])
    @pytest.mark.parametrize(
        ("elapsed_sec", "expected"),
        [
            (0, False),
            (299, False),
            (300, True),
            (301, True),
        ],
    )
    def test_cooldown_300s_blocks_299s_and_allows_300s_for_every_mode(
        self,
        mode: str,
        elapsed_sec: int,
        expected: bool,
    ) -> None:
        state = _state(
            mode=mode,
            cooldown_sec=300,
            status="active",
            last_fired_at_ms=BASE_TS_MS,
            last_fired_bar_ts_ms=BASE_TS_MS,
            last_fired_trading_date=VN_DAY_1,
        )
        assert (
            may_fire(
                state,
                bar_ts_ms=BASE_TS_MS + 60_000,
                now_ms=BASE_TS_MS + elapsed_sec * 1_000,
                trading_date=VN_DAY_2,
            )
            is expected
        )

    def test_unknown_mode_raises(self) -> None:
        state = _state(mode="bogus")
        with pytest.raises(ValueError, match="Unknown alert mode"):
            may_fire(state, bar_ts_ms=BASE_TS_MS, now_ms=BASE_TS_MS, trading_date=VN_DAY_1)
