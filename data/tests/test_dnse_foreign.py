import json
from collections.abc import Callable
from datetime import date
from pathlib import Path

import httpx
import pytest

from gemtrade_data.adapters.base import SourceAuthError, SourceSymbolError, SourceUnavailable
from gemtrade_data.adapters.dnse_client import DnseClient, DnseClientConfig
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.realtime.dnse_budget import foreign_budget
from gemtrade_data.realtime.dnse_foreign import fetch_foreign_day, map_foreign_row
from gemtrade_data.realtime.dnse_messages import UnmappableMessageError

FIXTURE = Path(__file__).parent / "fixtures" / "dnse" / "foreign_trading_fpt.json"
ROW = json.loads(FIXTURE.read_text(encoding="utf-8"))["foreigners"][0]
DAY = date(2026, 12, 11)


def test_maps_totals_in_vnd() -> None:
    flow = map_foreign_row(ROW)
    assert flow.model_dump() == {
        "symbol": "FPT",
        "ts": 1_796_977_989_657,
        "buyVolume": 3_796_812,
        "buyValue": 181_546_210_900,
        "sellVolume": 1_518_807,
        "sellValue": 72_616_176_350,
        "netVolume": 2_278_005,
        "netValue": 108_930_034_550,
        "roomRemaining": 438_460_750,
    }


def test_uses_transact_time_and_preserves_negative_net_and_missing_room() -> None:
    row = {**ROW, "transactTime": {"Seconds": 1_796_977_989, "Nanos": 0}, "totalBuyVolume": "10"}
    del row["foreignerOrderLimitQuantity"]
    flow = map_foreign_row(row)
    assert flow.ts == 1_796_977_989_000
    assert flow.netVolume == -1_518_797
    assert flow.roomRemaining is None


@pytest.mark.parametrize("value", ["abc", "-1", "1.5", "NaN", "Infinity", str(2**53), None, True])
def test_rejects_invalid_total(value: object) -> None:
    with pytest.raises(UnmappableMessageError):
        map_foreign_row({**ROW, "totalBuyVolume": value})


@pytest.mark.parametrize("field", ["symbol", "time", "totalBuyTradedAmount", "totalSellVolume"])
def test_rejects_missing_required_fields(field: str) -> None:
    with pytest.raises(UnmappableMessageError):
        map_foreign_row({key: value for key, value in ROW.items() if key != field})


def _client(handler: Callable[[httpx.Request], httpx.Response]) -> DnseClient:
    config = DnseClientConfig(base_url="https://dnse.test", api_key="k", api_secret="s")
    return DnseClient(config, transport=httpx.MockTransport(handler))


def test_fetch_sends_one_vn_day_in_epoch_seconds_and_takes_first_descending_row() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/price/FPT/foreign-trading"
        assert dict(request.url.params) == {
            "from": "1796922000",
            "to": "1797008399",
            "order": "DESC",
            "limit": "1",
            "boardId": "G1",
        }
        older = {**ROW, "time": "2026-12-11 10:00:00.000", "totalBuyVolume": "1"}
        return httpx.Response(200, json={"foreigners": [ROW, older], "nextPageToken": "x"})

    assert fetch_foreign_day(_client(handler), "FPT", DAY) == map_foreign_row(ROW)


def test_empty_day_is_none() -> None:
    client = _client(lambda _: httpx.Response(200, json={"foreigners": []}))
    assert fetch_foreign_day(client, "FPT", date(2026, 4, 1)) is None


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"foreigners": [None]},
        {"foreigners": [ROW | {"symbol": "VNM"}]},
        {"foreigners": [ROW | {"time": "2026-12-10 15:00:00.000"}]},
    ],
)
def test_malformed_or_wrong_snapshot_is_not_an_empty_day(body: object) -> None:
    with pytest.raises(SourceUnavailable):
        fetch_foreign_day(_client(lambda _: httpx.Response(200, json=body)), "FPT", DAY)


def test_range_error_is_unavailable_but_denied_credentials_still_abort() -> None:
    body = {"errorCode": "400", "message": "range exceeds maximum time range"}
    with pytest.raises(SourceUnavailable, match="range"):
        fetch_foreign_day(_client(lambda _: httpx.Response(400, json=body)), "FPT", DAY)
    with pytest.raises(SourceAuthError):
        fetch_foreign_day(_client(lambda _: httpx.Response(403, json={})), "FPT", DAY)


@pytest.mark.parametrize(
    ("status", "body"),
    [(404, {}), (400, {"errorCode": "400", "message": "board not found"})],
)
def test_other_client_errors_fail_only_that_symbol(status: int, body: object) -> None:
    # A delisted symbol's 404 must not stop the nightly job or the poller round.
    with pytest.raises(SourceSymbolError, match="HTTP"):
        fetch_foreign_day(_client(lambda _: httpx.Response(status, json=body)), "OLD", DAY)


def test_unauthorized_still_aborts() -> None:
    with pytest.raises(SourceAuthError):
        fetch_foreign_day(_client(lambda _: httpx.Response(401, json={})), "FPT", DAY)


def test_foreign_budget_has_one_thousand_calls_per_vn_hour() -> None:
    clock = ReplayClock()
    clock.advance_to(1_796_977_989_657)
    budget = foreign_budget(clock)
    assert all(budget.try_acquire() for _ in range(1_000))
    assert not budget.try_acquire()
    clock.advance_to(1_796_977_989_657 + 3_600_000)
    assert budget.try_acquire()
