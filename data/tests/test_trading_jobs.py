import datetime
import json

import httpx
import pytest

from gemtrade_data.orchestration.trading_jobs import (
    HttpTradingJobs,
    TradingJobsError,
    job_outcome,
)


def test_run_posts_trading_date_with_bearer() -> None:
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(
            200,
            json={
                "job": "settle-t2",
                "tradingDate": "2026-11-24",
                "status": "success",
                "rows": 3,
                "detail": {"accountsChecked": 2, "journalsPosted": 3},
            },
        )

    client = HttpTradingJobs(
        base_url="http://127.0.0.1:8091",
        token="secret-token-value-12345678901234",
        transport=httpx.MockTransport(handler),
    )
    res = client.run("settle-t2", datetime.date(2026, 11, 24))
    assert res.rows == 3
    assert res.status.value == "success"
    assert len(captured) == 1
    req = captured[0]
    assert req.url.path == "/internal/jobs/settle-t2"
    assert req.headers["authorization"] == "Bearer secret-token-value-12345678901234"
    assert json.loads(req.content) == {"tradingDate": "2026-11-24"}

    outcome = job_outcome(res)
    assert outcome.status == "success"
    assert outcome.rows == 3


def test_non_200_raises_without_leaking_the_token() -> None:
    token = "super-secret-token-must-never-leak"

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"detail": "boom"})

    client = HttpTradingJobs(
        base_url="http://127.0.0.1:8091",
        token=token,
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(TradingJobsError) as exc_info:
        client.run("settle-t2", datetime.date(2026, 11, 24))
    message = str(exc_info.value)
    assert "500" in message
    assert "settle-t2" in message
    assert token not in message


def test_connection_refused_names_the_url() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    client = HttpTradingJobs(
        base_url="http://127.0.0.1:8091",
        token="t" * 32,
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(TradingJobsError) as exc_info:
        client.run("reconcile-ledger", datetime.date(2026, 11, 24))
    assert "http://127.0.0.1:8091" in str(exc_info.value)
