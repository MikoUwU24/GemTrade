import asyncio
import json
from pathlib import Path
from unittest.mock import Mock

import pytest

from gemtrade_data.adapters.base import SourceAuthError, SourceQuotaError, SourceUnavailable
from gemtrade_data.contracts._generated import Phase, SessionEvent
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.realtime.dnse_budget import RequestBudget
from gemtrade_data.realtime.foreign_poller import (
    FOREIGN_POLL_INTERVAL_S,
    FOREIGN_POLL_PACE_S,
    ForeignPoller,
)
from gemtrade_data.realtime.session_hours import LivePhases

FIXTURE = Path(__file__).parent / "fixtures" / "dnse" / "foreign_trading_fpt.json"
ROW = json.loads(FIXTURE.read_text(encoding="utf-8"))["foreigners"][0]
SYMBOLS = {"SHS": "HNX", "ACV": "UPCOM"}
NOW = 1_796_977_989_657 - 5 * 3_600_000  # 10:33 VN


PAUSES: list[float] = []


async def _record_pause(seconds: float) -> None:
    PAUSES.append(seconds)


def _poller(phase: Phase, limit: int = 1_000) -> tuple[ForeignPoller, Mock, Mock, ReplayClock]:
    clock = ReplayClock()
    clock.advance_to(NOW)
    phases = LivePhases()
    for market in SYMBOLS.values():
        phases.record(SessionEvent(v=1, kind="session", market=market, phase=phase, ts=NOW))
    client, store = Mock(), Mock()

    def get(path: str, _params: object) -> dict[str, object]:
        return {"foreigners": [{**ROW, "symbol": path.split("/")[2]}]}

    client.get.side_effect = get
    budget = RequestBudget("foreign", hourly_limit=limit, daily_limit=None, clock=clock)
    PAUSES.clear()
    poller = ForeignPoller(
        client, store, budget, clock, SYMBOLS, phases=phases, sleep=_record_pause
    )
    return poller, client, store, clock


def test_each_stock_in_continuous_phase_is_polled() -> None:
    poller, client, store, _ = _poller(Phase.CONT)
    assert FOREIGN_POLL_INTERVAL_S == 900
    asyncio.run(poller.run_once())
    assert [call.args[0].symbol for call in store.write.call_args_list] == ["SHS", "ACV"]
    assert client.get.call_count == 2


def test_requests_are_spaced_to_the_hourly_budget_not_fired_back_to_back() -> None:
    poller, client, _, _ = _poller(Phase.CONT)
    asyncio.run(poller.run_once())
    assert client.get.call_count == 2
    assert pytest.approx(3.6) == FOREIGN_POLL_PACE_S
    assert PAUSES == [FOREIGN_POLL_PACE_S, FOREIGN_POLL_PACE_S]


def test_quota_breaks_the_round_and_resumes_with_next_stock(
    caplog: pytest.LogCaptureFixture,
) -> None:
    poller, client, store, clock = _poller(Phase.CONT, 1)
    asyncio.run(poller.run_once())
    assert client.get.call_count == 1 and "budget" in caplog.text
    assert store.write.call_args.args[0].symbol == "SHS"
    clock.advance_to(NOW + 3_600_000)
    asyncio.run(poller.run_once())
    assert store.write.call_args.args[0].symbol == "ACV"


def test_bad_symbol_does_not_stop_other_stocks(caplog: pytest.LogCaptureFixture) -> None:
    poller, client, store, _ = _poller(Phase.CONT)
    client.get.side_effect = [
        SourceUnavailable("outage"),
        {"foreigners": [{**ROW, "symbol": "ACV"}]},
    ]
    asyncio.run(poller.run_once())
    assert "SHS" in caplog.text and "outage" in caplog.text
    assert store.write.call_args.args[0].symbol == "ACV"


@pytest.mark.parametrize("phase", [Phase.ATO, Phase.BREAK, Phase.ATC, Phase.CLOSED])
def test_no_requests_outside_continuous_phase(phase: Phase) -> None:
    poller, client, store, _ = _poller(phase)
    asyncio.run(poller.run_once())
    client.get.assert_not_called()
    store.write.assert_not_called()


def test_stale_phase_cannot_spend_tomorrows_quota() -> None:
    poller, client, _, clock = _poller(Phase.CONT)
    clock.advance_to(NOW + 86_400_000)
    asyncio.run(poller.run_once())
    client.get.assert_not_called()


def test_client_error_on_one_stock_does_not_block_the_rest(
    caplog: pytest.LogCaptureFixture,
) -> None:
    poller, client, store, _ = _poller(Phase.CONT)
    client.get.side_effect = [
        SourceAuthError("DNSE returned HTTP 404"),
        {"foreigners": [{**ROW, "symbol": "ACV"}]},
    ]
    asyncio.run(poller.run_once())
    assert "SHS" in caplog.text and "404" in caplog.text
    assert store.write.call_args.args[0].symbol == "ACV"


def test_source_quota_refusal_ends_the_round_and_retries_the_same_stock(
    caplog: pytest.LogCaptureFixture,
) -> None:
    poller, client, store, clock = _poller(Phase.CONT)
    client.get.side_effect = [
        SourceQuotaError("DNSE returned HTTP 429"),
        {"foreigners": [{**ROW, "symbol": "SHS"}]},
        {"foreigners": [{**ROW, "symbol": "ACV"}]},
    ]
    asyncio.run(poller.run_once())
    assert client.get.call_count == 1 and "quota" in caplog.text
    store.write.assert_not_called()
    clock.advance_to(NOW + 60_000)
    asyncio.run(poller.run_once())
    assert [call.args[0].symbol for call in store.write.call_args_list] == ["SHS", "ACV"]
