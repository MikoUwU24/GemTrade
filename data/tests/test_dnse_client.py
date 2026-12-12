import re
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

import httpx
import pytest

from gemtrade_data.adapters.base import (
    SourceAuthError,
    SourceQuotaError,
    SourceSymbolError,
    SourceUnavailable,
)
from gemtrade_data.adapters.dnse_client import (
    DnseClient,
    DnseClientConfig,
    SigningInput,
    sign,
    signature_header,
)

DATE = "Fri, 15 May 2026 07:11:30 +0000"
NONCE = "c9a8f88b472c9721fde161e0d89df8cc"


def _config(date_header: str = "Date") -> DnseClientConfig:
    return DnseClientConfig(
        base_url="https://dnse.test", api_key="k", api_secret="test-secret", date_header=date_header
    )


def _client(handler: httpx.MockTransport, date_header: str = "Date") -> DnseClient:
    return DnseClient(_config(date_header), transport=handler)


def _json_handler(status: int, body: object) -> httpx.MockTransport:
    return httpx.MockTransport(lambda request: httpx.Response(status, json=body))


def test_sign_matches_vector_date_header() -> None:
    signing_input = SigningInput("GET", "/price/ohlc", "Date", DATE, NONCE)
    assert sign("test-secret", signing_input) == "iQVEqw2fdWFK61Tq45tBUebaLwunpSQZI7yoPg8zu5M%3D"


def test_sign_matches_vector_aux_date_header() -> None:
    signing_input = SigningInput("GET", "/price/ohlc", "X-Aux-Date", DATE, NONCE)
    assert sign("test-secret", signing_input) == "5yJIVyirs8ORse4TWIvqEzu%2BByBICi3CsU6L9ujr1Co%3D"


def test_signature_header_format() -> None:
    signing_input = SigningInput("GET", "/price/ohlc", "Date", DATE, "n1")
    assert signature_header("k", signing_input, "SIG") == (
        'Signature keyId="k",algorithm="hmac-sha256",headers="(request-target) date",'
        'signature="SIG",nonce="n1"'
    )


def test_get_sends_signed_headers() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"t": []})

    result = _client(httpx.MockTransport(handler)).get("/price/ohlc", {"symbol": "FPT"})
    assert result == {"t": []}
    request = seen[0]
    assert request.url.query == b"symbol=FPT"
    assert request.headers["x-api-key"] == "k"
    assert request.headers["version"] == "2026-07-23"
    date_value = request.headers["Date"]
    sent_at = parsedate_to_datetime(date_value)
    assert abs((datetime.now(UTC) - sent_at).total_seconds()) < 5
    header = request.headers["X-Signature"]
    nonce = re.search(r'nonce="([^"]+)"', header)
    assert nonce is not None
    expected = sign(
        "test-secret", SigningInput("GET", "/price/ohlc", "Date", date_value, nonce.group(1))
    )
    assert f'signature="{expected}"' in header


def test_get_uses_configured_date_header() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={})

    _client(httpx.MockTransport(handler), "X-Aux-Date").get("/price/ohlc", {})
    assert "X-Aux-Date" in seen[0].headers
    assert 'headers="(request-target) x-aux-date"' in seen[0].headers["X-Signature"]


def test_nonce_fresh_per_request() -> None:
    nonces: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        match = re.search(r'nonce="([^"]+)"', request.headers["X-Signature"])
        assert match is not None
        nonces.append(match.group(1))
        return httpx.Response(200, json={})

    client = _client(httpx.MockTransport(handler))
    client.get("/price/ohlc", {})
    client.get("/price/ohlc", {})
    assert nonces[0] != nonces[1]


@pytest.mark.parametrize("status", [429, 503])
def test_rate_limit_and_server_errors_are_unavailable(status: int) -> None:
    with pytest.raises(SourceUnavailable, match=str(status)):
        _client(_json_handler(status, {"error": "Rate Limit Exceeded"})).get("/p", {})


def test_connect_error_is_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom")

    with pytest.raises(SourceUnavailable, match="boom"):
        _client(httpx.MockTransport(handler)).get("/p", {})


def test_quota_exceeded_is_unavailable_and_suggests_incremental() -> None:
    body = {"status": "error", "message": "Quota exceeded", "code": "OA-401"}
    with pytest.raises(SourceQuotaError, match="--incremental"):
        _client(_json_handler(403, body)).get("/p", {})


def test_rate_limit_is_a_quota_refusal_but_server_error_is_not() -> None:
    with pytest.raises(SourceQuotaError, match="429"):
        _client(_json_handler(429, {"error": "Rate Limit Exceeded"})).get("/p", {})
    with pytest.raises(SourceUnavailable) as info:
        _client(_json_handler(503, {"error": "down"})).get("/p", {})
    assert not isinstance(info.value, SourceQuotaError)


def test_bad_key_is_auth_error_naming_key_and_code() -> None:
    body = {"code": "OA-401", "message": "API Key không hợp lệ hoặc đã bị xóa"}
    with pytest.raises(SourceAuthError) as info:
        _client(_json_handler(401, body)).get("/p", {})
    assert "DNSE_API_KEY" in str(info.value)
    assert "OA-401" in str(info.value)


def test_bad_signature_is_auth_error_naming_date_header_and_clock() -> None:
    body = {
        "status": "error",
        "code": "OA-400",
        "message": "Authorization field missing, malformed or invalid",
    }
    with pytest.raises(SourceAuthError) as info:
        _client(_json_handler(400, body)).get("/p", {})
    assert "DNSE_DATE_HEADER" in str(info.value)
    assert "clock" in str(info.value)


def test_invalid_symbol_is_symbol_error_not_auth_error() -> None:
    body = {"code": "BAD_REQUEST", "message": "invalid symbol"}
    with pytest.raises(SourceSymbolError, match="ZZZZZ") as info:
        _client(_json_handler(400, body)).get("/price/ohlc", {"symbol": "ZZZZZ"})
    assert not isinstance(info.value, SourceAuthError)


def test_forbidden_without_quota_code_is_auth_error() -> None:
    with pytest.raises(SourceAuthError, match="403"):
        _client(_json_handler(403, {"message": "Forbidden"})).get("/p", {})


def test_client_error_with_non_json_body_is_auth_error() -> None:
    transport = httpx.MockTransport(lambda request: httpx.Response(404, text="not found"))
    with pytest.raises(SourceAuthError, match="404"):
        _client(transport).get("/p", {})


def test_success_with_non_json_body_is_unavailable() -> None:
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text="<html>"))
    with pytest.raises(SourceUnavailable, match="non-JSON"):
        _client(transport).get("/p", {})


def test_success_with_json_list_is_unavailable() -> None:
    with pytest.raises(SourceUnavailable, match="JSON object"):
        _client(_json_handler(200, [1, 2])).get("/p", {})
