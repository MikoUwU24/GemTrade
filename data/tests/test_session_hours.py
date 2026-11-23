import datetime

from gemtrade_data.marketdata.clock import VIETNAM_TZ
from gemtrade_data.realtime.session_hours import (
    CachedTradingCalendar,
    always_in_session,
    in_session,
    resolve_session_mode,
)


class AlwaysTrading:
    def is_trading_day(self, day: datetime.date) -> bool:
        return True


def _vn(day: int, hour: int, minute: int) -> datetime.datetime:
    # 2026-11-23 is a Monday, 2026-11-28 a Saturday.
    return datetime.datetime(2026, 11, day, hour, minute, tzinfo=VIETNAM_TZ).astimezone(
        datetime.UTC
    )


def test_morning_and_afternoon_sessions() -> None:
    calendar = AlwaysTrading()
    assert in_session(_vn(23, 9, 0), calendar)
    assert in_session(_vn(23, 11, 29), calendar)
    assert not in_session(_vn(23, 11, 30), calendar)
    assert not in_session(_vn(23, 11, 31), calendar)
    assert in_session(_vn(23, 13, 0), calendar)
    assert in_session(_vn(23, 14, 44), calendar)
    assert not in_session(_vn(23, 14, 45), calendar)
    assert not in_session(_vn(23, 8, 59), calendar)


def test_non_trading_day_is_never_in_session() -> None:
    calendar = CachedTradingCalendar(lambda day: day.weekday() < 5)
    assert not in_session(_vn(28, 10, 0), calendar)
    assert in_session(_vn(23, 10, 0), calendar)


def test_calendar_loads_once_per_date() -> None:
    loaded: list[datetime.date] = []

    def load(day: datetime.date) -> bool:
        loaded.append(day)
        return True

    calendar = CachedTradingCalendar(load)
    for minute in range(10):
        in_session(_vn(23, 10, minute), calendar)
    in_session(_vn(24, 10, 0), calendar)
    assert loaded == [datetime.date(2026, 11, 23), datetime.date(2026, 11, 24)]


def test_auto_mode_picks_policy_from_market_prefix() -> None:
    assert resolve_session_mode("auto", ["BINANCE"]) == "always"
    assert resolve_session_mode("auto", ["HOSE", "HNX"]) == "hose"
    assert resolve_session_mode("hose", ["BINANCE"]) == "hose"
    assert resolve_session_mode("always", ["HOSE"]) == "always"


def test_always_policy_is_in_session_on_saturday_evening() -> None:
    assert always_in_session(_vn(28, 20, 0))
    assert not in_session(_vn(28, 20, 0), AlwaysTrading())
