"""Unit tests for the pure checks the live DNSE test applies to real data."""

import datetime

from live.live_checks import (
    US_TZ,
    ReceivedTick,
    lag_violations,
    side_coverage,
    trading_window_skip_reason,
    us_session_skip_reason,
    volume_mismatches,
)

from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.marketdata.clock import VIETNAM_TZ


def _vn(day: int, hour: int, minute: int) -> datetime.datetime:
    # 2026-11-25 is a Wednesday, 2026-11-28 a Saturday.
    return datetime.datetime(2026, 11, day, hour, minute, tzinfo=VIETNAM_TZ)


def test_window_is_continuous_matching_away_from_the_phase_edges() -> None:
    assert trading_window_skip_reason(_vn(25, 9, 20)) is None
    assert trading_window_skip_reason(_vn(25, 11, 24)) is None
    assert trading_window_skip_reason(_vn(25, 13, 5)) is None
    assert trading_window_skip_reason(_vn(25, 14, 24)) is None
    for outside in (_vn(25, 9, 7), _vn(25, 11, 25), _vn(25, 12, 0), _vn(25, 14, 25)):
        reason = trading_window_skip_reason(outside)
        assert reason is not None
        assert "09:20-11:25" in reason
    weekend = trading_window_skip_reason(_vn(28, 10, 0))
    assert weekend is not None
    assert "weekend" in weekend


def _tick(seq: int, vol: int, sym: str = "FPT", side: Side = Side.B, ts: int = 0) -> Tick:
    return Tick(v=1, src="dnse", sym=sym, ts=ts, px=1, vol=vol, side=side, seq=seq)


def test_volume_matches_cumulative_delta_times_unit() -> None:
    ticks = [_tick(100, 50), _tick(105, 50), _tick(112, 70)]
    assert volume_mismatches(ticks, {"FPT": 10}) == []


def test_missing_trade_shows_as_a_volume_mismatch() -> None:
    ticks = [_tick(100, 50), _tick(112, 70)]  # the 105 trade (50 shares) never arrived
    mismatches = volume_mismatches(ticks, {"FPT": 10})
    assert len(mismatches) == 1
    assert "FPT" in mismatches[0]


def test_wrong_volume_unit_is_caught() -> None:
    ticks = [_tick(100, 5), _tick(105, 5), _tick(112, 7)]  # vol not multiplied by 10
    assert volume_mismatches(ticks, {"FPT": 10}) != []


def test_lag_over_limit_is_reported() -> None:
    received = [
        ReceivedTick(_tick(1, 10, ts=100_000_000), received_ms=100_030_000),
        ReceivedTick(_tick(2, 10, ts=100_000_000 - 7 * 3_600_000), received_ms=100_000_500),
    ]
    assert len(lag_violations(received, max_lag_ms=60_000)) == 1


def test_side_coverage_needs_buys_and_sells() -> None:
    assert side_coverage([_tick(1, 10, side=Side.B), _tick(2, 10, side=Side.S)]) == set()
    assert side_coverage([_tick(1, 10, side=Side.B), _tick(2, 10, side=Side.U)]) == {Side.S}


def _et(day: int, hour: int, minute: int) -> datetime.datetime:
    # 2026-12-14 is a Monday, 2026-12-12 a Saturday (EST, UTC-5).
    return datetime.datetime(2026, 12, day, hour, minute, tzinfo=US_TZ)


def test_us_session_window_is_the_regular_session_with_margins() -> None:
    assert us_session_skip_reason(_et(14, 9, 35)) is None
    assert us_session_skip_reason(_et(14, 15, 54)) is None
    for outside in (_et(14, 9, 30), _et(14, 15, 55), _et(14, 20, 0)):
        reason = us_session_skip_reason(outside)
        assert reason is not None
        assert "09:35-15:55 ET" in reason
    weekend = us_session_skip_reason(_et(12, 11, 0))
    assert weekend is not None
    assert "weekend" in weekend
