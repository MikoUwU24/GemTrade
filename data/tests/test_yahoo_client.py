from __future__ import annotations

import asyncio
import json
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest

from gemtrade_data.adapters.base import SourceRateLimited, SourceSymbolError, SourceUnavailable
from gemtrade_data.international.yahoo_client import (
    YAHOO_USER_AGENT,
    AsyncYahooClient,
    YahooBar,
    YahooClient,
    YahooDividend,
    YahooSplit,
    parse_chart,
)

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "yahoo"


def _load_fixture(name: str) -> dict[str, Any]:
    return dict(json.loads((FIXTURES_DIR / name).read_text(encoding="utf-8")))


def test_parse_chart_aapl_1d_skips_null_closes_parses_utc_and_decimal_cents_and_events() -> None:
    payload = _load_fixture("chart_aapl_1d.json")
    chart = parse_chart(payload, price_scale=2)

    assert chart.symbol == "AAPL"
    assert chart.currency == "USD"
    assert chart.is_pence is False
    assert chart.exchange_timezone == "America/New_York"
    assert chart.instrument_type == "EQUITY"

    # 4th bar in fixture has close=null and must be skipped.
    assert len(chart.bars) == 3
    assert chart.bars[0] == YahooBar(
        ts=datetime(2026, 12, 9, 14, 30, tzinfo=UTC),
        trading_date=date(2026, 12, 9),
        open=33613,
        high=33800,
        low=33550,
        close=33725,
        volume=40120000,
    )
    # 338.6499938964844 -> 33865 cents
    assert chart.bars[1].close == 33865
    assert chart.bars[1].volume == 41435669
    # 338.005 -> 33801, 337.495 -> 33750, 339.105 -> 33911 (ROUND_HALF_UP via Decimal)
    assert chart.bars[2].open == 33801
    assert chart.bars[2].low == 33750
    assert chart.bars[2].close == 33911
    assert chart.bars[2].ts == datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
    assert chart.bars[2].trading_date == date(2026, 12, 11)

    assert chart.dividends == (
        YahooDividend(
            ts=datetime.fromtimestamp(1794493800, tz=UTC),
            ex_date=date(2026, 11, 12),
            amount=Decimal("0.27"),
        ),
    )
    assert chart.splits == (
        YahooSplit(
            ts=datetime.fromtimestamp(1598880600, tz=UTC),
            ex_date=date(2020, 8, 31),
            numerator=Decimal("4.0"),
            denominator=Decimal("1.0"),
            split_ratio="4:1",
        ),
    )


def test_parse_chart_nvda_events_handles_multiple_splits_and_dividends() -> None:
    chart = parse_chart(_load_fixture("chart_nvda_events_1d.json"), price_scale=2)
    assert chart.currency == "USD"
    assert len(chart.bars) == 2
    assert chart.bars[-1].close == 12753
    assert [s.split_ratio for s in chart.splits] == ["4:1", "10:1"]
    assert len(chart.dividends) == 1
    assert chart.dividends[0].amount == Decimal("0.25")


def test_parse_chart_gspc_index_and_vod_l_gbp_pence_detection() -> None:
    gspc = parse_chart(_load_fixture("chart_gspc_1d.json"), price_scale=2)
    assert gspc.symbol == "^GSPC"
    assert gspc.currency == "USD"
    assert gspc.is_pence is False
    assert gspc.instrument_type == "INDEX"
    assert gspc.bars[-1].close == 706617

    vod = parse_chart(_load_fixture("chart_vod_l_15m.json"), price_scale=2)
    assert vod.symbol == "VOD.L"
    assert vod.currency == "GBp"
    assert vod.is_pence is True
    assert vod.exchange_timezone == "Europe/London"
    assert vod.bars[-1].close == 11550


def test_parse_chart_fx_uses_last_non_null_close_and_utc_bar_start() -> None:
    eur = parse_chart(_load_fixture("chart_eurusd_15m.json"))
    jpy = parse_chart(_load_fixture("chart_jpy_15m.json"))

    # Trailing 23:45 bar has close=null; last non-null is 23:30 UTC.
    eur_last = eur.last_non_null_close()
    assert eur_last is not None
    assert eur_last.ts == datetime(2026, 12, 11, 23, 30, tzinfo=UTC)
    assert eur_last.close == Decimal("1.05275")

    jpy_last = jpy.last_non_null_close()
    assert jpy_last is not None
    assert jpy_last.ts == datetime(2026, 12, 11, 23, 30, tzinfo=UTC)
    assert jpy_last.close == Decimal("153.555")


def test_yahoo_client_sync_and_async_use_generic_user_agent_and_encode_params() -> None:
    seen_requests: list[httpx.Request] = []
    aapl_payload = _load_fixture("chart_aapl_1d.json")
    eur_payload = _load_fixture("chart_eurusd_15m.json")

    def handler(request: httpx.Request) -> httpx.Response:
        seen_requests.append(request)
        if request.url.path.endswith("/EURUSD=X"):
            return httpx.Response(200, json=eur_payload)
        return httpx.Response(200, json=aapl_payload)

    assert "@" not in YAHOO_USER_AGENT
    assert "gemtrade" in YAHOO_USER_AGENT.lower() or "mozilla" in YAHOO_USER_AGENT.lower()

    with YahooClient(transport=httpx.MockTransport(handler)) as sync_client:
        chart = sync_client.chart(
            "AAPL",
            interval="1d",
            start=date(2026, 12, 1),
            end=date(2026, 12, 12),
            events="div,splits",
        )
    assert chart.symbol == "AAPL"
    assert len(seen_requests) == 1
    req = seen_requests[0]
    assert req.headers["user-agent"] == YAHOO_USER_AGENT
    assert req.url.params["interval"] == "1d"
    assert req.url.params["events"] == "div,splits"
    assert req.url.params["includePrePost"] == "false"
    assert int(req.url.params["period1"]) < int(req.url.params["period2"])

    async def run_async() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            async_client = AsyncYahooClient(http)
            fx_chart = await async_client.chart("EURUSD=X", interval="15m", range_str="5d")
            last = fx_chart.last_non_null_close()
            assert last is not None
            assert last.close == Decimal("1.05275")

    asyncio.run(run_async())
    assert seen_requests[1].url.params["range"] == "5d"


def test_yahoo_client_maps_http_and_chart_errors() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if "RATELIMIT" in request.url.path:
            return httpx.Response(429, text="rate limited")
        if "MISSING" in request.url.path:
            return httpx.Response(
                404,
                json={"chart": {"result": None, "error": {"code": "Not Found"}}},
            )
        if "DOWN" in request.url.path:
            return httpx.Response(503, text="upstream down")
        raise httpx.ConnectError("network failed", request=request)

    with YahooClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(SourceRateLimited):
            client.chart("RATELIMIT")
        with pytest.raises(SourceSymbolError):
            client.chart("MISSING")
        with pytest.raises(SourceUnavailable):
            client.chart("DOWN")
        with pytest.raises(SourceUnavailable):
            client.chart("CONNERR")
