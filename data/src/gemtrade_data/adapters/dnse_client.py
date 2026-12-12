import base64
import hashlib
import hmac
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import quote

import httpx

from gemtrade_data.adapters.base import (
    SourceAuthError,
    SourceQuotaError,
    SourceSymbolError,
    SourceUnavailable,
)

REQUEST_TIMEOUT_SEC = 30.0
HTTP_BAD_REQUEST = 400
HTTP_FORBIDDEN = 403
HTTP_TOO_MANY_REQUESTS = 429
HTTP_CLIENT_ERROR = 400
HTTP_SERVER_ERROR = 500
AUTH_HINT = (
    "check DNSE_API_KEY / DNSE_API_SECRET in infra/.env, that the system clock is within "
    "1 minute of real time, and DNSE_DATE_HEADER (Date or X-Aux-Date)"
)


@dataclass(frozen=True)
class SigningInput:
    method: str
    path: str
    date_header: str
    date_value: str
    nonce: str


@dataclass(frozen=True)
class DnseClientConfig:
    base_url: str
    api_key: str
    api_secret: str
    date_header: str = "Date"
    api_version: str = "2026-07-23"


def sign(secret: str, signing_input: SigningInput) -> str:
    signing_string = "\n".join(
        (
            f"(request-target): {signing_input.method.lower()} {signing_input.path}",
            f"{signing_input.date_header.lower()}: {signing_input.date_value}",
            f"nonce: {signing_input.nonce}",
        )
    )
    digest = hmac.new(secret.encode(), signing_string.encode(), hashlib.sha256).digest()
    return quote(base64.b64encode(digest).decode(), safe="")


def signature_header(api_key: str, signing_input: SigningInput, signature: str) -> str:
    return (
        f'Signature keyId="{api_key}",algorithm="hmac-sha256",'
        f'headers="(request-target) {signing_input.date_header.lower()}",'
        f'signature="{signature}",nonce="{signing_input.nonce}"'
    )


def _error_detail(response: httpx.Response) -> dict[str, str]:
    try:
        body = response.json()
    except ValueError:
        return {}
    if not isinstance(body, dict):
        return {}
    return {
        key: str(body[key]) for key in ("code", "message", "error") if body.get(key) is not None
    }


def _client_error_message(path: str, status: int, detail: Mapping[str, str]) -> str:
    parts = [f"HTTP {status}", *(f"{key}={value}" for key, value in detail.items())]
    return f"DNSE rejected the request for {path} ({', '.join(parts)}); {AUTH_HINT}"


class DnseClient:
    """Signed HTTP access to DNSE LightSpeed REST; returns JSON objects, never domain types."""

    def __init__(
        self, config: DnseClientConfig, transport: httpx.BaseTransport | None = None
    ) -> None:
        self._config = config
        self._http = httpx.Client(
            base_url=config.base_url.rstrip("/"), transport=transport, timeout=REQUEST_TIMEOUT_SEC
        )

    def get(self, path: str, params: Mapping[str, str | int]) -> dict[str, object]:
        body = self._request(path, params)
        if not isinstance(body, dict):
            raise SourceUnavailable(
                f"DNSE returned a {type(body).__name__}, not a JSON object, for {path}; retry later"
            )
        return body

    def get_list(self, path: str, params: Mapping[str, str | int]) -> list[dict[str, object]]:
        """For endpoints that answer with a JSON array (e.g. `/price/{symbol}/secdef`)."""
        body = self._request(path, params)
        if not isinstance(body, list):
            raise SourceUnavailable(
                f"DNSE returned a {type(body).__name__}, not a JSON array, for {path}; retry later"
            )
        return [row for row in body if isinstance(row, dict)]

    def _request(self, path: str, params: Mapping[str, str | int]) -> object:
        try:
            response = self._http.get(path, params=dict(params), headers=self._signed_headers(path))
        except httpx.HTTPError as exc:
            raise SourceUnavailable(
                f"DNSE request GET {path} failed ({exc}); check the network and retry"
            ) from exc
        return self._unwrap(path, params, response)

    def _signed_headers(self, path: str) -> dict[str, str]:
        config = self._config
        signing_input = SigningInput(
            method="GET",
            path=path,
            date_header=config.date_header,
            date_value=datetime.now(UTC).strftime("%a, %d %b %Y %H:%M:%S %z"),
            nonce=uuid.uuid4().hex,
        )
        signature = sign(config.api_secret, signing_input)
        return {
            "x-api-key": config.api_key,
            config.date_header: signing_input.date_value,
            "X-Signature": signature_header(config.api_key, signing_input, signature),
            "version": config.api_version,
        }

    @staticmethod
    def _unwrap(path: str, params: Mapping[str, str | int], response: httpx.Response) -> object:
        status = response.status_code
        if status == HTTP_TOO_MANY_REQUESTS:
            raise SourceQuotaError(f"DNSE returned HTTP {status} for {path}; wait and retry")
        if status >= HTTP_SERVER_ERROR:
            raise SourceUnavailable(f"DNSE returned HTTP {status} for {path}; wait and retry")
        if status >= HTTP_CLIENT_ERROR:
            detail = _error_detail(response)
            text = " ".join((detail.get("message", ""), detail.get("error", ""))).lower()
            if status == HTTP_FORBIDDEN and "quota" in text:
                raise SourceQuotaError(
                    f"DNSE quota exceeded for {path}; rerun with --incremental after the quota "
                    "resets"
                )
            if status == HTTP_BAD_REQUEST and detail.get("message", "").lower() == "invalid symbol":
                raise SourceSymbolError(
                    f"DNSE does not know symbol {params.get('symbol')} ({path}); check the "
                    "symbol or drop it from instruments"
                )
            raise SourceAuthError(_client_error_message(path, status, detail))
        try:
            return response.json()
        except ValueError as exc:
            raise SourceUnavailable(
                f"DNSE returned non-JSON (HTTP {status}) for {path}; retry later"
            ) from exc
