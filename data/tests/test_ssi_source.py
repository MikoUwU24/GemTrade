import json
import os
from datetime import date
from pathlib import Path

import httpx
import pytest

from gemtrade_data.adapters.ssi_client import SsiFcDataClient
from gemtrade_data.adapters.ssi_source import SsiSource, build_ssi_source
from gemtrade_data.config import Settings

FIXTURES = Path(__file__).parent / "fixtures"
TOKEN_PATH = "/api/v2/Market/AccessToken"


def _load(name: str) -> dict[str, object]:
    loaded: dict[str, object] = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
    return loaded


def _records(name: str) -> list[dict[str, object]]:
    data = _load(name)["data"]
    assert isinstance(data, list)
    return data


def _source(handler: httpx.MockTransport) -> SsiSource:
    return SsiSource(SsiFcDataClient("https://ssi.test", "cid", "sec", transport=handler))


def _dispatch(
    requests: list[httpx.Request], routes: dict[str, dict[str, object]]
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return httpx.Response(
                200, json={"data": {"accessToken": "tok"}, "message": "Success", "status": 200}
            )
        requests.append(request)
        return httpx.Response(200, json=routes[request.url.path])

    return httpx.MockTransport(handler)


def test_parse_daily_fixture() -> None:
    source = _source(httpx.MockTransport(lambda r: httpx.Response(500)))
    bars = source.parse_daily("FPT", "stock", _records("ssi_daily_ohlc_fpt.json"))
    assert [b.date for b in bars] == [
        date(2024, 3, 4),
        date(2024, 3, 5),
        date(2024, 3, 7),
        date(2024, 3, 8),
    ]
    first = bars[0]
    assert (first.open, first.high, first.low, first.close) == (100500, 102000, 100000, 101700)
    assert first.volume == 1500000
    assert first.source == "ssi_fcdata"
    assert first.symbol == "FPT"


def test_parse_daily_index_uses_scale_2_and_internal_symbol() -> None:
    source = _source(httpx.MockTransport(lambda r: httpx.Response(500)))
    bars = source.parse_daily("VNINDEX", "index", _records("ssi_daily_ohlc_vnindex.json"))
    assert bars[0].symbol == "VNINDEX"
    assert bars[0].open == 125510
    assert bars[0].low == 125046  # 1250.455 rounds half up


def test_parse_daily_empty_returns_empty() -> None:
    source = _source(httpx.MockTransport(lambda r: httpx.Response(500)))
    assert source.parse_daily("FPT", "stock", []) == []


def test_list_instruments_maps_kind_and_appends_indices() -> None:
    details = _load("ssi_securities_details_hose.json")
    empty: dict[str, object] = {"data": [], "message": "Success", "status": 200, "totalRecord": 0}
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return httpx.Response(
                200, json={"data": {"accessToken": "tok"}, "message": "Success", "status": 200}
            )
        seen.append(request)
        return httpx.Response(
            200, json=details if request.url.params["market"] == "HOSE" else empty
        )

    instruments = _source(httpx.MockTransport(handler)).list_instruments()
    by_symbol = {i.symbol: i for i in instruments}
    assert by_symbol["FPT"].kind == "stock"
    assert by_symbol["FPT"].exchange == "HOSE"
    assert by_symbol["E1VFVN30"].kind == "etf"
    assert "CFPT2401" not in by_symbol
    assert by_symbol["VNINDEX"].kind == "index"
    assert by_symbol["VNINDEX"].price_scale == 2
    assert by_symbol["VNINDEX"].exchange == "INDEX"
    assert {i.kind for i in instruments} <= {"stock", "etf", "index"}
    assert [r.url.params["market"] for r in seen] == ["HOSE", "HNX", "UPCOM"]


def test_list_instruments_accepts_lowercase_repeated_key_and_dedupes() -> None:
    page: dict[str, object] = {
        "data": [
            {
                "repeatedinfoList": [
                    {"Symbol": "FPT", "SymbolName": "FPT", "SecType": "S", "Exchange": "HOSE"},
                    {"Symbol": "FPT", "SymbolName": "FPT", "SecType": "S", "Exchange": "HOSE"},
                ]
            }
        ],
        "message": "Success",
        "status": 200,
        "totalRecord": 1,
    }
    source = _source(_dispatch([], {"/api/v2/Market/SecuritiesDetails": page}))
    stocks = [i for i in source.list_instruments() if i.symbol == "FPT"]
    assert len(stocks) == 1


def test_fetch_daily_splits_range_into_365_day_windows() -> None:
    requests: list[httpx.Request] = []
    empty: dict[str, object] = {"data": [], "message": "Success", "status": 200, "totalRecord": 0}
    source = _source(_dispatch(requests, {"/api/v2/Market/DailyOhlc": empty}))
    source.fetch_daily("VNINDEX", date(2015, 1, 1), date(2017, 6, 30))
    windows = [(r.url.params["fromDate"], r.url.params["toDate"]) for r in requests]
    assert windows == [
        ("01/01/2015", "31/12/2015"),
        ("01/01/2016", "30/12/2016"),
        ("31/12/2016", "30/06/2017"),
    ]
    assert {r.url.params["symbol"] for r in requests} == {"VNIndex"}
    assert {r.url.params["ascending"] for r in requests} == {"true"}


def test_fetch_daily_returns_records_unchanged() -> None:
    fixture = _load("ssi_daily_ohlc_fpt.json")
    source = _source(_dispatch([], {"/api/v2/Market/DailyOhlc": fixture}))
    assert source.fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8)) == fixture["data"]


def test_build_ssi_source_requires_keys() -> None:
    settings = Settings.from_env({"DATABASE_URL": "postgres://x"})
    with pytest.raises(ValueError, match="SSI_CONSUMER_ID") as info:
        build_ssi_source(settings)
    assert "SSI_CONSUMER_SECRET" in str(info.value)
    assert "infra/.env" in str(info.value)


def test_build_ssi_source_with_keys() -> None:
    settings = Settings.from_env(
        {"DATABASE_URL": "postgres://x", "SSI_CONSUMER_ID": "a", "SSI_CONSUMER_SECRET": "b"}
    )
    assert build_ssi_source(settings).name == "ssi_fcdata"


@pytest.mark.live
@pytest.mark.skipif(not os.environ.get("SSI_CONSUMER_ID"), reason="SSI_CONSUMER_ID not set")
def test_live_fetch_fpt() -> None:
    source = build_ssi_source(Settings.from_env(dict(os.environ)))
    records = source.fetch_daily("FPT", date(2024, 3, 1), date(2024, 3, 8))
    assert len(records) >= 4
    assert all(bar.close > 1000 for bar in source.parse_daily("FPT", "stock", records))
