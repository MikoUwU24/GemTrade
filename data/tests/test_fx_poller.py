from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest

from gemtrade_data.international.fx_poller import FX_PAIRS, FxRatesRepo, poll_fx
from gemtrade_data.international.yahoo_client import AsyncYahooClient

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "yahoo"


def _load_fixture(name: str) -> dict[str, Any]:
    return dict(json.loads((FIXTURES_DIR / name).read_text(encoding="utf-8")))


def _fx_transport(*, fail_symbol: str | None = None) -> httpx.MockTransport:
    by_symbol = {
        "EURUSD=X": _load_fixture("chart_eurusd_15m.json"),
        "GBPUSD=X": _load_fixture("chart_gbpusd_15m.json"),
        "JPY=X": _load_fixture("chart_jpy_15m.json"),
    }

    def handler(request: httpx.Request) -> httpx.Response:
        sym = request.url.path.rsplit("/", 1)[-1]
        if fail_symbol and sym == fail_symbol:
            return httpx.Response(503, text="yahoo fx transient error")
        payload = by_symbol.get(sym)
        if payload is None:
            return httpx.Response(
                404, json={"chart": {"result": None, "error": {"code": "Not Found"}}}
            )
        return httpx.Response(200, json=payload)

    return httpx.MockTransport(handler)


@pytest.mark.db
def test_poll_fx_writes_all_three_pairs_and_is_idempotent(db_conn: psycopg.Connection) -> None:
    expected_ts = datetime(2026, 12, 11, 23, 30, tzinfo=UTC)
    repo = FxRatesRepo(db_conn)
    now = datetime(2026, 12, 12, 0, 0, tzinfo=UTC)

    async def run() -> tuple[Any, Any]:
        async with httpx.AsyncClient(transport=_fx_transport()) as http:
            client = AsyncYahooClient(http)
            first = await poll_fx(now, client=client, repo=repo)
            second = await poll_fx(now, client=client, repo=repo)
            return first, second

    first, second = asyncio.run(run())

    assert len(FX_PAIRS) == 3
    assert first.status == "success"
    assert first.pairs_ok == 3
    assert first.pairs_failed == []
    assert first.written == 3
    assert second.status == "success"
    assert second.written == 3

    rows = db_conn.execute("SELECT pair, ts, rate, source FROM fx_rates ORDER BY pair").fetchall()
    assert rows == [
        ("EURUSD", expected_ts, Decimal("1.05275000"), "yahoo"),
        ("GBPUSD", expected_ts, Decimal("1.26185000"), "yahoo"),
        ("USDJPY", expected_ts, Decimal("153.55500000"), "yahoo"),
    ]


@pytest.mark.db
def test_poll_fx_isolates_single_pair_failure_and_commits_others(
    db_conn: psycopg.Connection, caplog: pytest.LogCaptureFixture
) -> None:
    repo = FxRatesRepo(db_conn)
    now = datetime(2026, 12, 12, 0, 0, tzinfo=UTC)

    async def run() -> Any:
        async with httpx.AsyncClient(transport=_fx_transport(fail_symbol="JPY=X")) as http:
            return await poll_fx(now, client=AsyncYahooClient(http), repo=repo)

    with caplog.at_level("WARNING"):
        outcome = asyncio.run(run())

    assert outcome.status == "partial"
    assert outcome.pairs_ok == 2
    assert outcome.pairs_failed == ["USDJPY"]
    assert "USDJPY" in caplog.text

    pairs = [
        row[0] for row in db_conn.execute("SELECT pair FROM fx_rates ORDER BY pair").fetchall()
    ]
    assert pairs == ["EURUSD", "GBPUSD"]
