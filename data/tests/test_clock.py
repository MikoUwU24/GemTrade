import datetime

from gemtrade_data.marketdata.clock import LiveClock, ReplayClock


def test_replay_clock_never_goes_back() -> None:
    clock = ReplayClock()
    clock.advance_to(1000)
    clock.advance_to(500)
    assert clock.now() == datetime.datetime.fromtimestamp(1.0, tz=datetime.UTC)


def test_replay_trading_date_uses_vietnam_time() -> None:
    clock = ReplayClock()
    ts = datetime.datetime(2026, 11, 23, 17, 30, tzinfo=datetime.UTC)
    clock.advance_to(int(ts.timestamp() * 1000))
    assert clock.trading_date() == datetime.date(2026, 11, 24)


def test_live_clock_uses_injected_function() -> None:
    fixed = datetime.datetime(2026, 11, 23, 3, 0, tzinfo=datetime.UTC)
    clock = LiveClock(clock_fn=lambda: fixed)
    assert clock.now() == fixed
    assert clock.trading_date() == datetime.date(2026, 11, 23)
