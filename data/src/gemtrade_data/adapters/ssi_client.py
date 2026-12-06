from collections.abc import Mapping
from typing import Any

import httpx

from gemtrade_data.adapters.base import SourceAuthError, SourceUnavailable

TOKEN_PATH = "/api/v2/Market/AccessToken"
PAGE_SIZE = 1000
MAX_PAGE_INDEX = 10
REQUEST_TIMEOUT_SEC = 30.0
HTTP_UNAUTHORIZED = 401
HTTP_TOO_MANY_REQUESTS = 429
HTTP_CLIENT_ERROR = 400
HTTP_SERVER_ERROR = 500
SUCCESS_STATUSES = (200, "200", "Success")
AUTH_HINT = "check SSI_CONSUMER_ID / SSI_CONSUMER_SECRET in infra/.env and the registered IP"


def _parse_total(raw: object) -> int | None:
    if isinstance(raw, bool) or not isinstance(raw, (int, str)):
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def _client_error_message(path: str, code: int, detail: str = "") -> str:
    suffix = f" ({detail})" if detail else ""
    return (
        f"SSI rejected the request for {path} with HTTP {code}{suffix}; {AUTH_HINT} "
        "(a 403 usually means the registered IP changed; update it on iBoard)"
    )


class SsiFcDataClient:
    """HTTP access to SSI FastConnect Data; returns envelopes, never domain types."""

    def __init__(
        self,
        base_url: str,
        consumer_id: str,
        consumer_secret: str,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._consumer_id = consumer_id
        self._consumer_secret = consumer_secret
        self._token: str | None = None
        self._http = httpx.Client(
            base_url=base_url.rstrip("/"), transport=transport, timeout=REQUEST_TIMEOUT_SEC
        )

    def close(self) -> None:
        self._http.close()

    def get(self, path: str, params: Mapping[str, str]) -> dict[str, object]:
        response = self._authorized_get(path, params)
        if response.status_code == HTTP_UNAUTHORIZED:
            self._token = None
            response = self._authorized_get(path, params)
            if response.status_code == HTTP_UNAUTHORIZED:
                raise SourceAuthError(
                    f"SSI rejected the access token for {path} twice; {AUTH_HINT}"
                )
        return self._unwrap(path, response)

    def get_all_pages(self, path: str, params: Mapping[str, str]) -> list[dict[str, object]]:
        items: list[dict[str, object]] = []
        for page_index in range(1, MAX_PAGE_INDEX + 1):
            envelope = self.get(
                path, {**params, "pageIndex": str(page_index), "pageSize": str(PAGE_SIZE)}
            )
            page = envelope.get("data")
            if not isinstance(page, list) or not page:
                return items
            items.extend(page)
            total = _parse_total(envelope.get("totalRecord"))
            # A short page is the last one even when totalRecord counts nested rows.
            if len(page) < PAGE_SIZE or (total is not None and len(items) >= total):
                return items
        raise ValueError(
            f"{path} still returned data after page {MAX_PAGE_INDEX} for {dict(params)}; "
            "narrow the request (for dated endpoints, use a shorter date range) and retry"
        )

    def _authorized_get(self, path: str, params: Mapping[str, str]) -> httpx.Response:
        token = self._token or self._fetch_token()
        return self._send(
            "GET", path, params=dict(params), headers={"Authorization": f"Bearer {token}"}
        )

    def _fetch_token(self) -> str:
        response = self._send(
            "POST",
            TOKEN_PATH,
            json={"consumerID": self._consumer_id, "consumerSecret": self._consumer_secret},
        )
        if response.status_code == HTTP_UNAUTHORIZED:
            raise SourceAuthError(f"SSI refused the consumer credentials; {AUTH_HINT}")
        data = self._unwrap(TOKEN_PATH, response).get("data")
        token = data.get("accessToken") if isinstance(data, dict) else None
        if not isinstance(token, str) or not token:
            raise SourceAuthError(f"SSI returned no accessToken; {AUTH_HINT}")
        self._token = token
        return token

    def _send(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        try:
            return self._http.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            raise SourceUnavailable(
                f"SSI request {method} {path} failed ({exc}); check the network and retry"
            ) from exc

    @staticmethod
    def _unwrap(path: str, response: httpx.Response) -> dict[str, object]:
        code = response.status_code
        if code == HTTP_TOO_MANY_REQUESTS or code >= HTTP_SERVER_ERROR:
            raise SourceUnavailable(f"SSI returned HTTP {code} for {path}; wait and retry")
        try:
            envelope: dict[str, object] = response.json()
        except ValueError as exc:
            if code >= HTTP_CLIENT_ERROR:
                raise SourceAuthError(_client_error_message(path, code)) from exc
            raise SourceUnavailable(
                f"SSI returned non-JSON (HTTP {code}) for {path}; retry later"
            ) from exc
        message = str(envelope.get("message") or "")
        is_success = message == "Success" or envelope.get("status") in SUCCESS_STATUSES
        if is_success:
            return envelope
        lowered = message.lower()
        if code >= HTTP_CLIENT_ERROR and "quota" not in lowered:
            raise SourceAuthError(_client_error_message(path, code, message))
        if "quota" in lowered:
            raise SourceUnavailable(
                f"SSI quota exceeded for {path} ({message}); slow down and retry"
            )
        if "invalid" in lowered:
            raise SourceAuthError(f"SSI reported invalid credentials ({message}); {AUTH_HINT}")
        raise SourceUnavailable(f"SSI error for {path}: {message or envelope!r}; retry later")
