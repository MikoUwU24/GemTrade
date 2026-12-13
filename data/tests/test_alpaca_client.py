from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from gemtrade_data.adapters.base import SourceAuthError, SourceRateLimited, SourceUnavailable
from gemtrade_data.international.alpaca_client import AlpacaBar, AlpacaClient

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "alpaca"


def _load_pages(filename: str) -> list[dict[str, Any]]:
    payload = json.loads((FIXTURES_DIR / filename).read_text(encoding="utf-8"))
    return list(payload["pages"])


def test_bars_15min_sip_parses_fixtures_with_pagination_and_decimal_rounding() -> None:
    pages = _load_pages("bars_15min_sip.json")
    seen_requests: list[httpx.Request] = []
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    def handler(request: httpx.Request) -> httpx.Response:
        seen_requests.append(request)
        token = request.url.params.get("page_token")
        page = pages[1] if token == "sip-page-2" else pages[0]
        return httpx.Response(200, json=page)

    start = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    end = datetime(2026, 12, 11, 15, 0, tzinfo=UTC)

    async def run() -> dict[str, list[AlpacaBar]]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            client = AlpacaClient(http, "PK-TEST-ID", "SK-TEST-SECRET", sleep=fake_sleep)
            return await client.bars(["AAPL.US", "BRK.B.US"], "15Min", start, end, "sip")

    result = asyncio.run(run())

    assert len(seen_requests) == 2
    assert sleeps == [pytest.approx(0.4)]
    first_req, second_req = seen_requests
    assert first_req.headers["APCA-API-KEY-ID"] == "PK-TEST-ID"
    assert first_req.headers["APCA-API-SECRET-KEY"] == "SK-TEST-SECRET"
    assert first_req.url.params["symbols"] == "AAPL,BRK.B"
    assert first_req.url.params["timeframe"] == "15Min"
    assert first_req.url.params["feed"] == "sip"
    assert "page_token" not in first_req.url.params
    assert second_req.url.params["page_token"] == "sip-page-2"

    aapl = result["AAPL.US"]
    assert len(aapl) == 3
    # 338.65 -> 33865, 342.3525 -> 34235, 341.045 -> 34105 (ROUND_HALF_UP)
    assert aapl[0] == AlpacaBar(
        ts=datetime(2026, 12, 11, 14, 30, tzinfo=UTC),
        open=34142,
        high=34235,
        low=33815,
        close=33865,
        volume=145000,
    )
    assert aapl[1].close == 34105
    assert aapl[2].ts == datetime(2026, 12, 11, 15, 0, tzinfo=UTC)

    brk = result["BRK.B.US"]
    assert len(brk) == 2
    # 562.835 -> 56284, 561.905 -> 56191 (ROUND_HALF_UP)
    assert brk[0].open == 56284
    assert brk[0].low == 56191
    assert brk[1].close == 56350


def test_bars_1min_iex_parses_fixtures_with_pagination() -> None:
    pages = _load_pages("bars_1min_iex.json")
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    def handler(request: httpx.Request) -> httpx.Response:
        token = request.url.params.get("page_token")
        page = pages[1] if token == "iex-page-2" else pages[0]
        return httpx.Response(200, json=page)

    start = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    end = datetime(2026, 12, 11, 14, 32, tzinfo=UTC)

    async def run() -> dict[str, list[AlpacaBar]]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            client = AlpacaClient(http, "PK-TEST-ID", "SK-TEST-SECRET", sleep=fake_sleep)
            return await client.bars(["AAPL.US", "BRK.B.US"], "1Min", start, end, "iex")

    result = asyncio.run(run())

    assert len(result["AAPL.US"]) == 2
    assert len(result["BRK.B.US"]) == 2
    assert result["AAPL.US"][0].open == 34105
    assert result["AAPL.US"][1].close == 34168
    assert sleeps == [pytest.approx(0.4)]


def test_bars_batches_symbols_in_100s_and_paces_every_request() -> None:
    symbols = [f"SYM{i:03d}.US" for i in range(250)]
    batch_sizes: list[int] = []
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    def handler(request: httpx.Request) -> httpx.Response:
        batch = request.url.params["symbols"].split(",")
        batch_sizes.append(len(batch))
        return httpx.Response(200, json={"bars": {}, "next_page_token": None})

    start = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    end = datetime(2026, 12, 11, 15, 0, tzinfo=UTC)

    async def run() -> dict[str, list[AlpacaBar]]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            client = AlpacaClient(http, "PK-ID", "SK-SECRET", sleep=fake_sleep)
            return await client.bars(symbols, "15Min", start, end, "sip")

    result = asyncio.run(run())

    assert batch_sizes == [100, 100, 50]
    assert len(sleeps) == 2
    assert all(s >= 0.4 for s in sleeps)
    assert set(result) == set(symbols)
    assert all(bars == [] for bars in result.values())


@pytest.mark.parametrize("status_code", [401, 403])
def test_auth_error_never_leaks_key_or_secret(status_code: int) -> None:
    key_id = "ALPACA-KEY-SHOULD-NOT-LEAK"
    secret = "ALPACA-SECRET-SHOULD-NOT-LEAK"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            status_code,
            json={"message": f"unauthorized for {key_id} / {secret}"},
        )

    start = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    end = datetime(2026, 12, 11, 15, 0, tzinfo=UTC)

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            client = AlpacaClient(http, key_id, secret)
            await client.bars(["AAPL.US"], "15Min", start, end, "sip")

    with pytest.raises(SourceAuthError) as exc_info:
        asyncio.run(run())

    msg = str(exc_info.value)
    assert key_id not in msg
    assert secret not in msg


def test_429_raises_source_rate_limited() -> None:
    key_id = "PK-RATE"
    secret = "SK-RATE"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"message": f"too many requests {key_id}"})

    start = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    end = datetime(2026, 12, 11, 15, 0, tzinfo=UTC)

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            client = AlpacaClient(http, key_id, secret)
            await client.bars(["AAPL.US"], "15Min", start, end, "sip")

    with pytest.raises(SourceRateLimited) as exc_info:
        asyncio.run(run())

    assert isinstance(exc_info.value, SourceUnavailable)
    assert key_id not in str(exc_info.value)
    assert secret not in str(exc_info.value)


def test_5xx_and_transport_error_raise_source_unavailable() -> None:
    key_id = "PK-ERR"
    secret = "SK-ERR"

    def server_err(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="service unavailable")

    def net_err(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"failed with {key_id} {secret}", request=request)

    start = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    end = datetime(2026, 12, 11, 15, 0, tzinfo=UTC)

    async def run(transport: httpx.MockTransport) -> None:
        async with httpx.AsyncClient(transport=transport) as http:
            client = AlpacaClient(http, key_id, secret)
            await client.bars(["AAPL.US"], "15Min", start, end, "sip")

    with pytest.raises(SourceUnavailable):
        asyncio.run(run(httpx.MockTransport(server_err)))

    with pytest.raises(SourceUnavailable) as exc_info:
        asyncio.run(run(httpx.MockTransport(net_err)))
    assert key_id not in str(exc_info.value)
    assert secret not in str(exc_info.value)


def test_empty_symbols_or_invalid_range_makes_no_requests() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json={"bars": {}})

    start = datetime(2026, 12, 11, 15, 0, tzinfo=UTC)
    end = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            client = AlpacaClient(http, "PK", "SK")
            assert await client.bars([], "15Min", end, start, "sip") == {}
            assert await client.bars(["AAPL.US"], "15Min", start, end, "sip") == {"AAPL.US": []}

    asyncio.run(run())
    assert calls == 0
