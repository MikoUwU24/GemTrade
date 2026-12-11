import datetime
import json
from pathlib import Path

import httpx
import pytest

from gemtrade_data.adapters.dnse_client import DnseClient, DnseClientConfig
from gemtrade_data.contracts._generated import Phase
from gemtrade_data.realtime.dnse_budget import RequestBudget
from gemtrade_data.realtime.dnse_messages import session_from_snapshot
from gemtrade_data.realtime.dnse_sessions import DnseSessionSnapshot

FIXTURES = Path(__file__).parent / "fixtures" / "dnse_stream"
TODAY = datetime.date(2026, 11, 24)
NOW = datetime.datetime(2026, 11, 24, 3, 0, tzinfo=datetime.UTC)  # 10:00 ICT
# Real reply of GET /market/trading-session?boardId=G1&tscProdGrpId=STO on 2026-11-24 09:30.
STALE_STO = {
    "marketId": "STO",
    "boardId": "G1",
    "tscProdGrpId": "STO",
    "tradingSessionId": "99",
    "eventId": "AC2",
    "time": "2026-11-23 14:45:00.050",
}


class FixedClock:
    def now(self) -> datetime.datetime:
        return NOW

    def trading_date(self) -> datetime.date:
        return TODAY


def _snapshot(group: str, event_id: str, session_id: str, time: str) -> dict[str, str]:
    return {
        "marketId": group,
        "boardId": "G1",
        "tscProdGrpId": group,
        "tradingSessionId": session_id,
        "eventId": event_id,
        "time": time,
    }


@pytest.mark.parametrize(
    ("raw", "market", "phase"),
    [
        (_snapshot("STO", "AB1", "40", "2026-11-24 09:15:00.010"), "HOSE", Phase.CONT),
        (_snapshot("STX", "AW8", "40", "2026-11-24 11:30:00.010"), "HNX", Phase.BREAK),
        (_snapshot("FIO", "BC1", "30", "2026-11-24 14:30:00.010"), "DERIVATIVES", Phase.ATC),
        # Unlisted eventId: fall back to the tradingSessionId enum.
        (_snapshot("UPX", "AX1", "40", "2026-11-24 09:00:00.000"), "UPCOM", Phase.CONT),
        # Latest event is from an earlier day: today has not opened yet.
        (STALE_STO, "HOSE", Phase.CLOSED),
        (_snapshot("STO", "AB1", "40", "2026-11-23 09:15:00.000"), "HOSE", Phase.CLOSED),
    ],
)
def test_snapshot_maps_to_the_current_phase(raw: dict[str, str], market: str, phase: Phase) -> None:
    event = session_from_snapshot(raw, today=TODAY)
    assert event is not None
    assert (event.market, event.phase) == (market, phase)


@pytest.mark.parametrize(
    "raw",
    [None, {}, {**STALE_STO, "tscProdGrpId": "HCX"}, {**STALE_STO, "time": "nope"},
     {**STALE_STO, "eventId": "ZZ1", "tradingSessionId": "77", "time": "2026-11-24 09:00:00.000"}],
)  # fmt: skip
def test_unusable_snapshot_is_none(raw: object) -> None:
    assert session_from_snapshot(raw, today=TODAY) is None


def _reply(*rows: dict[str, str]) -> dict[str, object]:
    """Shape of the real reply (tests/fixtures/dnse_stream/rest_trading_session_sto.json)."""
    return {"tradingSessions": list(rows)}


def test_real_reply_fixture_unwraps_to_closed_hose() -> None:
    payload = json.loads((FIXTURES / "rest_trading_session_sto.json").read_text(encoding="utf-8"))

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["tscProdGrpId"] != "STO":
            return httpx.Response(200, json={"tradingSessions": []})
        return httpx.Response(200, json=payload)

    snapshot = DnseSessionSnapshot(_client(httpx.MockTransport(handler)), clock=FixedClock())
    events = snapshot.current_sessions()
    assert [(e.market, e.phase) for e in events] == [("HOSE", Phase.CLOSED)]


def test_latest_row_wins_when_the_reply_lists_several() -> None:
    older = _snapshot("STO", "AB1", "40", "2026-11-24 09:15:00.000")
    newer = _snapshot("STO", "AW8", "40", "2026-11-24 11:30:00.000")

    def handler(request: httpx.Request) -> httpx.Response:
        rows = [newer, older] if request.url.params["tscProdGrpId"] == "STO" else []
        return httpx.Response(200, json=_reply(*rows))

    snapshot = DnseSessionSnapshot(_client(httpx.MockTransport(handler)), clock=FixedClock())
    assert [e.phase for e in snapshot.current_sessions()] == [Phase.BREAK]


def _client(handler: httpx.MockTransport) -> DnseClient:
    config = DnseClientConfig(base_url="https://dnse.test", api_key="k", api_secret="s")
    return DnseClient(config, transport=handler)


def test_snapshot_asks_every_session_group() -> None:
    groups: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        group = request.url.params["tscProdGrpId"]
        groups.append(group)
        assert request.url.path == "/market/trading-session"
        assert request.url.params["boardId"] == "G1"
        return httpx.Response(200, json=_reply({**STALE_STO, "tscProdGrpId": group}))

    events = DnseSessionSnapshot(_client(httpx.MockTransport(handler)), clock=FixedClock())
    markets = [event.market for event in events.current_sessions()]
    assert groups == ["STO", "STX", "UPX", "FIO"]
    assert markets == ["HOSE", "HNX", "UPCOM", "DERIVATIVES"]


def test_snapshot_stays_within_its_budget_and_survives_errors() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["tscProdGrpId"] == "STO":
            return httpx.Response(503)
        return httpx.Response(200, json=_reply({**STALE_STO, "tscProdGrpId": "STX"}))

    budget = RequestBudget("trading-session", hourly_limit=2, daily_limit=None, clock=FixedClock())
    snapshot = DnseSessionSnapshot(
        _client(httpx.MockTransport(handler)), clock=FixedClock(), budget=budget
    )
    assert [event.market for event in snapshot.current_sessions()] == ["HNX"]
    assert snapshot.current_sessions() == []
