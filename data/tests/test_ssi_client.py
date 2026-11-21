import json
from collections.abc import Callable

import httpx
import pytest

from gemtrade_data.adapters.base import SourceAuthError, SourceUnavailable
from gemtrade_data.adapters.ssi_client import SsiFcDataClient

BASE = "https://ssi.test"
TOKEN_PATH = "/api/v2/Market/AccessToken"
Handler = Callable[[httpx.Request], httpx.Response]


def _envelope(data: list[dict[str, object]], total: int | None = None) -> dict[str, object]:
    return {
        "data": data,
        "message": "Success",
        "status": 200,
        "totalRecord": len(data) if total is None else total,
    }


def _token_response() -> httpx.Response:
    return httpx.Response(
        200, json={"data": {"accessToken": "tok"}, "message": "Success", "status": 200}
    )


def _client(handler: Handler) -> SsiFcDataClient:
    return SsiFcDataClient(BASE, "cid", "sec", transport=httpx.MockTransport(handler))


def test_fetches_token_once_and_sends_bearer() -> None:
    token_calls: list[dict[str, object]] = []
    auth_headers: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            token_calls.append(json.loads(request.content))
            return _token_response()
        auth_headers.append(request.headers["Authorization"])
        return httpx.Response(200, json=_envelope([]))

    client = _client(handler)
    client.get("/api/v2/Market/DailyOhlc", {"symbol": "FPT"})
    client.get("/api/v2/Market/DailyOhlc", {"symbol": "FPT"})
    assert token_calls == [{"consumerID": "cid", "consumerSecret": "sec"}]
    assert auth_headers == ["Bearer tok", "Bearer tok"]


def test_refreshes_token_once_on_401() -> None:
    state = {"data_calls": 0, "token_calls": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            state["token_calls"] += 1
            return _token_response()
        state["data_calls"] += 1
        if state["data_calls"] == 1:
            return httpx.Response(401)
        return httpx.Response(200, json=_envelope([]))

    result = _client(handler).get("/api/v2/Market/DailyOhlc", {})
    assert result["message"] == "Success"
    assert state == {"data_calls": 2, "token_calls": 2}


def test_second_401_raises_auth_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        return httpx.Response(401)

    with pytest.raises(SourceAuthError, match="SSI_CONSUMER_ID"):
        _client(handler).get("/api/v2/Market/DailyOhlc", {})


def test_quota_message_raises_source_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        body = {
            "data": None,
            "message": "API calls quota exceeded! Maximum 1 per 1s",
            "status": 429,
        }
        return httpx.Response(200, json=body)

    with pytest.raises(SourceUnavailable, match="quota"):
        _client(handler).get("/api/v2/Market/DailyOhlc", {})


def test_invalid_message_raises_auth_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json={"data": None, "message": "Invalid consumer", "status": 400}
        )

    with pytest.raises(SourceAuthError):
        _client(handler).get("/api/v2/Market/DailyOhlc", {})


@pytest.mark.parametrize("status_code", [400, 403, 404])
def test_non_json_4xx_raises_auth_error(status_code: int) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        return httpx.Response(status_code, text="<html>Forbidden</html>")

    with pytest.raises(SourceAuthError, match="registered IP"):
        _client(handler).get("/api/v2/Market/DailyOhlc", {})


def test_json_403_raises_auth_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        return httpx.Response(403, json={"message": "IP not allowed", "status": 403})

    with pytest.raises(SourceAuthError, match="IP not allowed"):
        _client(handler).get("/api/v2/Market/DailyOhlc", {})


def test_http_429_raises_source_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        return httpx.Response(429, text="slow down")

    with pytest.raises(SourceUnavailable):
        _client(handler).get("/api/v2/Market/DailyOhlc", {})


def test_http_5xx_raises_source_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        return httpx.Response(503)

    with pytest.raises(SourceUnavailable, match="503"):
        _client(handler).get("/api/v2/Market/DailyOhlc", {})


def test_network_error_raises_source_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom", request=request)

    with pytest.raises(SourceUnavailable):
        _client(handler).get("/api/v2/Market/DailyOhlc", {})


def test_get_all_pages_collects_until_total() -> None:
    pages: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        index = int(request.url.params["pageIndex"])
        assert request.url.params["pageSize"] == "1000"
        pages.append(request.url.params["pageIndex"])
        size = 1000 if index == 1 else 500
        items: list[dict[str, object]] = [{"n": i} for i in range(size)]
        return httpx.Response(200, json=_envelope(items, total=1500))

    items = _client(handler).get_all_pages("/api/v2/Market/DailyOhlc", {"symbol": "FPT"})
    assert len(items) == 1500
    assert pages == ["1", "2"]


def test_get_all_pages_beyond_page_10_raises_value_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        return httpx.Response(200, json=_envelope([{"n": 1}] * 1000, total=50_000))

    with pytest.raises(ValueError, match="narrow the request"):
        _client(handler).get_all_pages("/api/v2/Market/DailyOhlc", {})


def test_get_all_pages_stops_on_short_page_when_total_counts_nested_rows() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        calls.append(request.url.params["pageIndex"])
        wrapper: list[dict[str, object]] = [{"RepeatedInfo": [{"Symbol": "FPT"}]}]
        if request.url.params["pageIndex"] == "2":
            wrapper = [{"RepeatedInfo": []}]
        return httpx.Response(200, json=_envelope(wrapper, total=400))

    items = _client(handler).get_all_pages("/api/v2/Market/SecuritiesDetails", {"market": "HOSE"})
    assert calls == ["1"]
    assert len(items) == 1


def test_get_all_pages_accepts_string_total_record() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        calls.append(request.url.params["pageIndex"])
        items: list[dict[str, object]] = [{"n": i} for i in range(1000)]
        body = _envelope(items)
        body["totalRecord"] = "1000"
        return httpx.Response(200, json=body)

    assert len(_client(handler).get_all_pages("/api/v2/Market/DailyOhlc", {})) == 1000
    assert calls == ["1"]


def test_get_all_pages_unparsable_total_is_unknown() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            return _token_response()
        body = _envelope([{"n": 1}] * (1000 if request.url.params["pageIndex"] == "1" else 3))
        body["totalRecord"] = "n/a"
        return httpx.Response(200, json=body)

    assert len(_client(handler).get_all_pages("/api/v2/Market/DailyOhlc", {})) == 1003
