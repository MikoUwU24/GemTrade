import json
import os
from collections.abc import Callable
from datetime import date
from pathlib import Path

import httpx
import pytest

from gemtrade_data.adapters.dnse_client import DnseClient, DnseClientConfig
from gemtrade_data.adapters.dnse_source import DnseSource, build_dnse_source
from gemtrade_data.config import Settings

FIXTURES = Path(__file__).parent / "fixtures"
EMPTY_OHLC: dict[str, object] = {
    "t": [],
    "o": [],
    "h": [],
    "l": [],
    "c": [],
    "v": [],
    "nextTime": 0,
}
FPT_FIRST_DAY = 1709485200  # 2024-03-04 00:00 +07:00
DAY = 86400


def _load(name: str) -> dict[str, object]:
    loaded: dict[str, object] = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
    return loaded


def _source(handler: Callable[[httpx.Request], httpx.Response]) -> DnseSource:
    config = DnseClientConfig("https://dnse.test", "k", "s")
    return DnseSource(DnseClient(config, transport=httpx.MockTransport(handler)))


def _unused_source() -> DnseSource:
    return _source(lambda request: httpx.Response(500))


def _ohlc(times: list[int], next_time: int = 0) -> dict[str, object]:
    count = len(times)
    return {
        "t": times,
        "o": [10.0] * count,
        "h": [11.0] * count,
        "l": [9.0] * count,
        "c": [10.5] * count,
        "v": [1000] * count,
        "nextTime": next_time,
    }


def _serve(
    requests: list[httpx.Request], responses: list[dict[str, object]]
) -> Callable[[httpx.Request], httpx.Response]:
    queue = list(responses)

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=queue.pop(0) if queue else EMPTY_OHLC)

    return handler


def _stock_record(**overrides: object) -> dict[str, object]:
    record: dict[str, object] = {
        "t": FPT_FIRST_DAY,
        "o": 23.8,
        "h": 23.9,
        "l": 23.7,
        "c": 23.75,
        "v": 1000,
    }
    return {**record, **overrides}


def test_parse_daily_fixture() -> None:
    source = _source(_serve([], [_load("dnse_ohlc_fpt.json")]))
    raw = source.fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8))
    bars = source.parse_daily("FPT", "stock", raw)
    assert [b.date for b in bars] == [
        date(2024, 3, 4),
        date(2024, 3, 5),
        date(2024, 3, 7),
        date(2024, 3, 8),
    ]
    first = bars[0]
    assert (first.open, first.high, first.low, first.close) == (100500, 102000, 100000, 101700)
    assert first.volume == 1500000
    assert first.source == "dnse_lightspeed"
    assert first.symbol == "FPT"


def test_parse_daily_utc_midnight_maps_to_same_vn_date() -> None:
    bars = _unused_source().parse_daily("FPT", "stock", [_stock_record(t=1709510400)])
    assert bars[0].date == date(2024, 3, 4)


def test_parse_daily_index_scale_2() -> None:
    source = _source(_serve([], [_load("dnse_ohlc_vnindex.json")]))
    raw = source.fetch_daily("VNINDEX", date(2024, 3, 4), date(2024, 3, 5))
    bars = source.parse_daily("VNINDEX", "index", raw)
    assert bars[0].open == 125510
    assert bars[0].low == 125046  # 1250.455 rounds half up


def test_parse_daily_thousand_vnd_rounding() -> None:
    bar = _unused_source().parse_daily("ACB", "stock", [_stock_record()])[0]
    assert (bar.open, bar.high, bar.low, bar.close) == (23800, 23900, 23700, 23750)


def test_fetch_daily_windows_and_params() -> None:
    requests: list[httpx.Request] = []
    source = _source(_serve(requests, []))
    source.fetch_daily("FPT", date(2015, 1, 1), date(2017, 6, 30))
    assert len(requests) == 3
    assert requests[0].url.params["from"] == "1420045200"
    assert requests[0].url.params["to"] == "1451581199"
    assert {r.url.params["resolution"] for r in requests} == {"1D"}
    assert {r.url.params["type"] for r in requests} == {"STOCK"}
    assert {r.url.params["symbol"] for r in requests} == {"FPT"}
    assert {r.url.path for r in requests} == {"/price/ohlc"}


def test_fetch_daily_index_symbol_and_type() -> None:
    requests: list[httpx.Request] = []
    _source(_serve(requests, [])).fetch_daily("HNXINDEX", date(2024, 3, 4), date(2024, 3, 8))
    assert requests[0].url.params["symbol"] == "HNX"
    assert requests[0].url.params["type"] == "INDEX"


def test_fetch_daily_returns_row_records() -> None:
    source = _source(_serve([], [_load("dnse_ohlc_fpt.json")]))
    records = source.fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8))
    assert len(records) == 4
    assert all(set(r) == {"t", "o", "h", "l", "c", "v"} for r in records)
    times = [int(str(r["t"])) for r in records]
    assert times == sorted(times)
    assert records[0] == {
        "t": FPT_FIRST_DAY,
        "o": 100.5,
        "h": 102,
        "l": 100,
        "c": 101.7,
        "v": 1500000,
    }


def test_fetch_daily_drops_out_of_window_and_duplicate_bars() -> None:
    inside = [FPT_FIRST_DAY, FPT_FIRST_DAY + DAY]
    times = [FPT_FIRST_DAY - DAY, *inside, inside[0], FPT_FIRST_DAY + 10 * DAY]
    source = _source(_serve([], [_ohlc(times)]))
    records = source.fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8))
    assert [r["t"] for r in records] == inside


def test_fetch_daily_follows_next_time_once() -> None:
    requests: list[httpx.Request] = []
    later = FPT_FIRST_DAY + 2 * DAY
    responses = [_ohlc([FPT_FIRST_DAY], next_time=later), _ohlc([later], next_time=0)]
    records = _source(_serve(requests, responses)).fetch_daily(
        "FPT", date(2024, 3, 4), date(2024, 3, 8)
    )
    assert [r["t"] for r in records] == [FPT_FIRST_DAY, later]
    assert len(requests) == 2
    assert requests[1].url.params["from"] == str(later)
    assert requests[1].url.params["to"] == requests[0].url.params["to"]


def test_fetch_daily_ignores_non_advancing_next_time() -> None:
    requests: list[httpx.Request] = []
    responses = [_ohlc([FPT_FIRST_DAY], next_time=FPT_FIRST_DAY - DAY)]
    _source(_serve(requests, responses)).fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8))
    assert len(requests) == 1


def test_fetch_daily_caps_next_time_loop() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        cursor = int(request.url.params["from"])
        return httpx.Response(200, json=_ohlc([], next_time=cursor + 1))

    with pytest.raises(ValueError, match="FPT"):
        _source(handler).fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8))
    assert len(requests) == 20


def test_fetch_daily_rejects_misaligned_arrays() -> None:
    payload = _ohlc([FPT_FIRST_DAY, FPT_FIRST_DAY + DAY])
    payload["c"] = [10.5]
    with pytest.raises(ValueError, match="FPT"):
        _source(_serve([], [payload])).fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8))


@pytest.mark.parametrize("payload", [{"nextTime": 0}, {"s": "no_data", "nextTime": 0}])
def test_fetch_daily_treats_payload_without_bar_keys_as_empty(payload: dict[str, object]) -> None:
    source = _source(_serve([], [payload]))
    assert source.fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8)) == []


def test_fetch_daily_rejects_null_time_naming_symbol() -> None:
    payload = _ohlc([FPT_FIRST_DAY])
    payload["t"] = [None]
    with pytest.raises(ValueError, match="FPT"):
        _source(_serve([], [payload])).fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8))


def test_fetch_daily_accepts_integral_float_time() -> None:
    payload = _ohlc([FPT_FIRST_DAY])
    payload["t"] = [float(FPT_FIRST_DAY)]
    records = _source(_serve([], [payload])).fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8))
    assert [r["t"] for r in records] == [FPT_FIRST_DAY]


def test_fetch_daily_dedupes_by_vn_trading_date() -> None:
    same_day = [FPT_FIRST_DAY, FPT_FIRST_DAY + 7 * 3600]
    records = _source(_serve([], [_ohlc(same_day)])).fetch_daily(
        "FPT", date(2024, 3, 4), date(2024, 3, 8)
    )
    assert [r["t"] for r in records] == [FPT_FIRST_DAY]


def test_fetch_daily_rejects_missing_key() -> None:
    payload = _ohlc([FPT_FIRST_DAY])
    del payload["v"]
    with pytest.raises(ValueError, match="FPT"):
        _source(_serve([], [payload])).fetch_daily("FPT", date(2024, 3, 4), date(2024, 3, 8))


def test_list_instruments_maps_markets_groups_and_indices() -> None:
    fixture = _load("dnse_instruments_sto_st.json")
    seen: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        pair = (request.url.params["marketId"], request.url.params["securityGroupId"])
        seen.append(pair)
        body: dict[str, object] = fixture if pair == ("STO", "ST") else {"data": [], "total": 0}
        return httpx.Response(200, json=body)

    instruments = _source(handler).list_instruments()
    by_symbol = {i.symbol: i for i in instruments}
    assert (by_symbol["FPT"].kind, by_symbol["FPT"].exchange) == ("stock", "HOSE")
    assert by_symbol["FPT"].name == "CTCP FPT"
    assert by_symbol["ACB"].name == "ACB"
    assert by_symbol["VNINDEX"].kind == "index"
    assert by_symbol["VNINDEX"].exchange == "INDEX"
    assert by_symbol["VNINDEX"].price_scale == 2
    assert {"VN30", "HNXINDEX", "UPCOMINDEX"} <= set(by_symbol)
    assert seen == [
        ("STO", "ST"),
        ("STO", "EF"),
        ("STX", "ST"),
        ("STX", "EF"),
        ("UPX", "ST"),
        ("UPX", "EF"),
    ]


def test_list_instruments_pages_until_total() -> None:
    requests: list[httpx.Request] = []

    def item(symbol: str) -> dict[str, object]:
        return {"symbol": symbol, "name": symbol}

    pages = {"1": [item("AAA"), item("BBB")], "2": [item("CCC")]}

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        is_target = (request.url.params["marketId"], request.url.params["securityGroupId"]) == (
            "STO",
            "ST",
        )
        data = pages.get(request.url.params["page"], []) if is_target else []
        return httpx.Response(200, json={"data": data, "total": 3 if is_target else 0})

    instruments = _source(handler).list_instruments()
    assert {"AAA", "BBB", "CCC"} <= {i.symbol for i in instruments}
    target = [
        r
        for r in requests
        if r.url.params["marketId"] == "STO" and r.url.params["securityGroupId"] == "ST"
    ]
    assert [r.url.params["page"] for r in target] == ["1", "2"]
    assert {r.url.params["limit"] for r in target} == {"500"}


def test_build_dnse_source_requires_keys() -> None:
    settings = Settings.from_env({"DATABASE_URL": "postgres://x"})
    with pytest.raises(ValueError, match="DNSE_API_KEY") as info:
        build_dnse_source(settings)
    assert "DNSE_API_SECRET" in str(info.value)
    assert "infra/.env" in str(info.value)


def test_build_dnse_source_with_keys() -> None:
    settings = Settings.from_env(
        {"DATABASE_URL": "postgres://x", "DNSE_API_KEY": "a", "DNSE_API_SECRET": "b"}
    )
    assert build_dnse_source(settings).name == "dnse_lightspeed"


@pytest.mark.live
@pytest.mark.skipif(not os.environ.get("DNSE_API_KEY"), reason="DNSE_API_KEY not set")
def test_live_fetch_fpt() -> None:
    source = build_dnse_source(Settings.from_env(dict(os.environ)))
    records = source.fetch_daily("FPT", date(2024, 3, 1), date(2024, 3, 8))
    assert len(records) >= 4
    closes = [bar.close for bar in source.parse_daily("FPT", "stock", records)]
    assert all(10_000 <= close <= 1_000_000 for close in closes)


@pytest.mark.live
@pytest.mark.skipif(not os.environ.get("DNSE_API_KEY"), reason="DNSE_API_KEY not set")
def test_live_fetch_vnindex() -> None:
    source = build_dnse_source(Settings.from_env(dict(os.environ)))
    records = source.fetch_daily("VNINDEX", date(2024, 1, 2), date(2024, 1, 31))
    assert len(records) >= 15
    closes = [bar.close for bar in source.parse_daily("VNINDEX", "index", records)]
    assert all(50_000 <= close <= 500_000 for close in closes)


@pytest.mark.live
@pytest.mark.skipif(not os.environ.get("DNSE_API_KEY"), reason="DNSE_API_KEY not set")
def test_live_list_instruments() -> None:
    source = build_dnse_source(Settings.from_env(dict(os.environ)))
    instruments = source.list_instruments()
    assert len(instruments) >= 1000
    assert any(i.symbol == "FPT" and i.exchange == "HOSE" for i in instruments)
