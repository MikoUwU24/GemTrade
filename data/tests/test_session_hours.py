import datetime

from gemtrade_data.contracts._generated import Phase, SessionEvent
from gemtrade_data.marketdata.clock import VIETNAM_TZ
from gemtrade_data.realtime.session_hours import (
    CachedTradingCalendar,
    LivePhases,
    always_in_session,
    hose_policy,
    in_session,
    resolve_session_mode,
    session_with_live_phases,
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


class FakeMonotonic:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_missing_calendar_row_means_weekdays_trade() -> None:
    """The calendar is built from EOD bars, so today's row never exists during the session."""
    policy = hose_policy(CachedTradingCalendar(lambda _day: None))
    assert policy(_vn(24, 10, 0))  # Tuesday
    assert not policy(_vn(24, 12, 0))  # lunch
    assert not policy(_vn(28, 10, 0))  # Saturday


def test_calendar_row_overrides_the_weekday_guess() -> None:
    holiday = datetime.date(2026, 11, 24)
    policy = hose_policy(CachedTradingCalendar(lambda day: False if day == holiday else None))
    assert not policy(_vn(24, 10, 0))
    assert policy(_vn(23, 10, 0))


def test_missing_row_is_rechecked_instead_of_cached() -> None:
    loaded: list[datetime.date] = []
    rows: dict[datetime.date, bool] = {}

    def load(day: datetime.date) -> bool | None:
        loaded.append(day)
        return rows.get(day)

    clock = FakeMonotonic()
    calendar = CachedTradingCalendar(load, recheck_s=300, monotonic=clock)
    day = datetime.date(2026, 11, 24)
    assert calendar.is_trading_day(day)
    clock.now = 299
    assert calendar.is_trading_day(day)
    assert len(loaded) == 1
    rows[day] = False  # a holiday row lands later in the day
    clock.now = 300
    assert not calendar.is_trading_day(day)
    clock.now = 10_000
    assert not calendar.is_trading_day(day)
    assert len(loaded) == 2  # a real row is cached


def test_calendar_load_failure_falls_back_to_weekday_and_retries() -> None:
    attempts: list[datetime.date] = []

    def load(day: datetime.date) -> bool | None:
        attempts.append(day)
        raise OSError("database down")

    clock = FakeMonotonic()
    calendar = CachedTradingCalendar(load, recheck_s=60, monotonic=clock)
    assert calendar.is_trading_day(datetime.date(2026, 11, 24))
    assert not calendar.is_trading_day(datetime.date(2026, 11, 28))
    clock.now = 60
    calendar.is_trading_day(datetime.date(2026, 11, 24))
    assert len(attempts) == 3


def _session(phase: Phase, ts: datetime.datetime, market: str = "HOSE") -> SessionEvent:
    return SessionEvent(
        v=1, kind="session", market=market, phase=phase, ts=int(ts.timestamp() * 1000)
    )


def test_live_open_phase_puts_the_market_in_session() -> None:
    closed_calendar = CachedTradingCalendar(lambda _day: False)
    phases = LivePhases()
    policy = session_with_live_phases(hose_policy(closed_calendar), phases)
    assert not policy(_vn(24, 10, 0))
    assert phases.record(_session(Phase.CONT, _vn(24, 9, 15)))
    assert policy(_vn(24, 10, 0))
    assert not policy(_vn(25, 10, 0))  # yesterday's phase says nothing about today
    phases.record(_session(Phase.CLOSED, _vn(24, 14, 46)))
    assert not policy(_vn(24, 14, 50))


def test_live_phases_drop_stale_and_repeated_events() -> None:
    phases = LivePhases()
    assert phases.record(_session(Phase.ATO, _vn(24, 9, 0)))
    assert not phases.record(_session(Phase.ATO, _vn(24, 9, 1)))
    assert phases.record(_session(Phase.CONT, _vn(24, 9, 15)))
    assert not phases.record(_session(Phase.ATO, _vn(24, 9, 10)))
    assert phases.latest("HOSE") == (Phase.CONT, int(_vn(24, 9, 15).timestamp() * 1000))


def test_live_open_phase_expires_at_15_00_when_closed_was_missed() -> None:
    phases = LivePhases()
    phases.record(_session(Phase.ATC, _vn(24, 14, 30)))
    assert phases.is_open("HOSE", _vn(24, 14, 59))
    assert not phases.is_open("HOSE", _vn(24, 15, 0))
    assert not phases.is_open("HOSE", _vn(24, 22, 0))


def test_post_close_cont_on_same_vn_date_is_ignored_and_next_day_accepted() -> None:
    """F7: HNX PLO (14:45-15:00) must not reopen CONT after CLOSED on the same VN date."""
    phases = LivePhases()
    assert phases.record(_session(Phase.CLOSED, _vn(30, 14, 45), market="HNX"))
    # PLO CONT at 14:55 on the same VN date is ignored; phase stays CLOSED.
    assert not phases.record(_session(Phase.CONT, _vn(30, 14, 55), market="HNX"))
    assert phases.latest("HNX") == (Phase.CLOSED, int(_vn(30, 14, 45).timestamp() * 1000))
    # CONT on the next trading date is accepted.
    next_day_open = datetime.datetime(2026, 12, 1, 9, 0, tzinfo=VIETNAM_TZ).astimezone(datetime.UTC)
    assert phases.record(_session(Phase.CONT, next_day_open, market="HNX"))
    assert phases.latest("HNX") == (Phase.CONT, int(next_day_open.timestamp() * 1000))


def test_preopen_closed_does_not_block_morning_cont_open() -> None:
    """A preopen CLOSED snapshot on the same morning must still allow 09:00 CONT."""
    phases = LivePhases()
    assert phases.record(_session(Phase.CLOSED, _vn(30, 8, 30), market="HNX"))
    assert phases.record(_session(Phase.CONT, _vn(30, 9, 0), market="HNX"))
    assert phases.latest("HNX") == (Phase.CONT, int(_vn(30, 9, 0).timestamp() * 1000))
