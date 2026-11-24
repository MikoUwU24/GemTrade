import datetime

import httpx
import pytest

from gemtrade_data.adapters.dnse_client import DnseClient, DnseClientConfig
from gemtrade_data.realtime.dnse_budget import (
    POLL_SHARE,
    TRADES_DAILY_LIMIT,
    TRADES_HOURLY_LIMIT,
    BudgetExhaustedError,
    RequestBudget,
)
from gemtrade_data.realtime.dnse_trades import DnseTradeHistory

NOON_VN = datetime.datetime(2026, 11, 23, 5, 0, tzinfo=datetime.UTC)


class MovingClock:
    def __init__(self, start: datetime.datetime = NOON_VN) -> None:
        self.current = start

    def now(self) -> datetime.datetime:
        return self.current

    def trading_date(self) -> datetime.date:
        return self.current.date()


def test_shared_limits_match_the_dnse_trades_quota() -> None:
    assert (TRADES_HOURLY_LIMIT, TRADES_DAILY_LIMIT) == (10_000, 100_000)
    assert 0 < POLL_SHARE < 1


def test_hourly_window_resets_on_the_next_hour() -> None:
    clock = MovingClock()
    budget = RequestBudget("trades", hourly_limit=2, daily_limit=None, clock=clock)
    assert [budget.try_acquire() for _ in range(3)] == [True, True, False]
    clock.current += datetime.timedelta(hours=1)
    assert budget.try_acquire()


def test_daily_window_resets_on_the_next_vietnam_day() -> None:
    clock = MovingClock()
    budget = RequestBudget("trades", hourly_limit=100, daily_limit=3, clock=clock)
    for hour in range(3):
        clock.current = NOON_VN + datetime.timedelta(hours=hour)
        assert budget.try_acquire()
    clock.current = NOON_VN + datetime.timedelta(hours=4)
    assert not budget.try_acquire()
    clock.current = NOON_VN + datetime.timedelta(days=1)
    assert budget.try_acquire()


def test_poll_share_leaves_the_rest_for_backfill() -> None:
    budget = RequestBudget("trades", hourly_limit=10, daily_limit=100, clock=MovingClock())
    polled = 0
    while budget.try_acquire(POLL_SHARE):
        polled += 1
    assert polled == 7
    assert [budget.try_acquire() for _ in range(4)] == [True, True, True, False]


def test_history_raises_when_the_budget_refuses_before_any_page() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={"trades": []})

    budget = RequestBudget("trades", hourly_limit=1, daily_limit=None, clock=MovingClock())
    config = DnseClientConfig(base_url="https://dnse.test", api_key="k", api_secret="s")
    history = DnseTradeHistory(
        DnseClient(config, transport=httpx.MockTransport(handler)), budget=budget
    )
    history.trades("FPT", 0, int(NOON_VN.timestamp() * 1000))
    with pytest.raises(BudgetExhaustedError, match="trades"):
        history.trades("FPT", 0, int(NOON_VN.timestamp() * 1000))
    assert len(calls) == 1
