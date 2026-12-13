from __future__ import annotations

import json
import os
from collections.abc import Iterator, Sequence
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, TRUNCATE_SQL

from gemtrade_data import cli
from gemtrade_data.adapters.base import SourceAuthError, SourceUnavailable
from gemtrade_data.db.job_runs import run_job
from gemtrade_data.international.alpaca_client import AlpacaBar
from gemtrade_data.international.delayed_poller import PollOutcome
from gemtrade_data.international.yahoo_client import YahooClient
from gemtrade_data.jobs import us_daily as us_daily_module
from gemtrade_data.jobs.calendar_markets import MarketCalendarRow, upsert_market_calendar
from gemtrade_data.jobs.us_daily import US_DAILY_PACE_S, sync_us_daily

ET = ZoneInfo("America/New_York")
FIXTURES_DIR = Path(__file__).parent / "fixtures" / "yahoo"


def _load_fixture(name: str) -> dict[str, Any]:
    return dict(json.loads((FIXTURES_DIR / name).read_text(encoding="utf-8")))


@pytest.fixture(autouse=True)
def _clean_committed(db_conn: psycopg.Connection) -> Iterator[None]:
    try:
        yield
    finally:
        db_conn.rollback()
        db_conn.execute(TRUNCATE_SQL)
        db_conn.commit()


def _seed_us_instruments(db_conn: psycopg.Connection, *symbols: tuple[str, str, str]) -> None:
    for sym, exchange, kind in symbols:
        db_conn.execute(
            """
            INSERT INTO instruments (
              symbol, exchange, name, kind, price_scale, status, market, currency
            )
            VALUES (%s, %s, %s, %s, 2, 'listed', 'us', 'USD')
            ON CONFLICT (symbol) DO UPDATE SET
              exchange = EXCLUDED.exchange,
              kind = EXCLUDED.kind,
              price_scale = EXCLUDED.price_scale,
              status = EXCLUDED.status,
              market = EXCLUDED.market,
              currency = EXCLUDED.currency
            """,
            (sym, exchange, sym, kind),
        )
    db_conn.commit()


class _FakeAlpacaClient:
    def __init__(self, responses: dict[str, list[AlpacaBar]]) -> None:
        self._responses = responses
        self.calls: list[tuple[list[str], str, datetime, datetime, str]] = []

    async def bars(
        self,
        symbols: Sequence[str],
        timeframe: str,
        start: datetime,
        end: datetime,
        feed: str = "sip",
    ) -> dict[str, list[AlpacaBar]]:
        self.calls.append((list(symbols), timeframe, start, end, feed))
        return {sym: list(self._responses.get(sym, [])) for sym in symbols}


@pytest.mark.db
def test_sync_us_daily_first_run_backfills_5y_paces_1s_writes_index_and_is_idempotent(
    db_conn: psycopg.Connection,
) -> None:
    _seed_us_instruments(
        db_conn,
        ("AAPL.US", "NASDAQ", "stock"),
        ("GSPC.US", "INDEX", "index"),
    )
    aapl_payload = _load_fixture("chart_aapl_1d.json")
    gspc_payload = _load_fixture("chart_gspc_1d.json")
    requests_seen: list[httpx.Request] = []
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests_seen.append(request)
        sym = request.url.path.rsplit("/", 1)[-1]
        if sym == "^GSPC":
            return httpx.Response(200, json=gspc_payload)
        return httpx.Response(200, json=aapl_payload)

    run_now = datetime(2026, 12, 12, 0, 30, tzinfo=UTC)
    with YahooClient(transport=httpx.MockTransport(handler)) as yahoo:
        first = sync_us_daily(
            db_conn,
            yahoo=yahoo,
            now=run_now,
            sleep=sleeps.append,
        )

    assert first.status == "success"
    assert first.rows == 5  # 3 AAPL bars + 2 ^GSPC bars
    assert sleeps == [pytest.approx(US_DAILY_PACE_S)]
    assert [req.url.path.rsplit("/", 1)[-1] for req in requests_seen] == ["AAPL", "^GSPC"]
    # First run requests 5 years back from run_date (2021-12-12).
    for req in requests_seen:
        p1 = datetime.fromtimestamp(int(req.url.params["period1"]), tz=UTC).date()
        assert p1 == date(2021, 12, 12)

    aapl_rows = db_conn.execute(
        "SELECT date, open, high, low, close, volume, source "
        "FROM ohlcv_1d WHERE symbol = 'AAPL.US' ORDER BY date"
    ).fetchall()
    assert len(aapl_rows) == 3
    assert aapl_rows[1] == (date(2026, 12, 10), 33750, 33925, 33680, 33865, 41435669, "yahoo")
    gspc_rows = db_conn.execute(
        "SELECT date, close, source FROM ohlcv_1d WHERE symbol = 'GSPC.US' ORDER BY date"
    ).fetchall()
    assert gspc_rows[-1] == (date(2026, 12, 11), 706617, "yahoo")

    # Second run fetches from last stored date (2026-12-11) and is idempotent.
    requests_seen.clear()
    sleeps.clear()
    with YahooClient(transport=httpx.MockTransport(handler)) as yahoo:
        second = sync_us_daily(
            db_conn,
            yahoo=yahoo,
            now=datetime(2026, 12, 13, 0, 30, tzinfo=UTC),
            sleep=sleeps.append,
        )

    assert second.status == "success"
    for req in requests_seen:
        p1 = datetime.fromtimestamp(int(req.url.params["period1"]), tz=UTC).date()
        assert p1 == date(2026, 12, 11)
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1d").fetchone() == (5,)


@pytest.mark.db
def test_sync_us_daily_one_symbol_failure_logs_skips_marks_partial_and_records_job_runs(
    db_conn: psycopg.Connection, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _seed_us_instruments(
        db_conn,
        ("AAPL.US", "NASDAQ", "stock"),
        ("BAD.US", "NYSE", "stock"),
    )
    aapl_payload = _load_fixture("chart_aapl_1d.json")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/BAD"):
            return httpx.Response(503, text="upstream error")
        return httpx.Response(200, json=aapl_payload)

    test_url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    monkeypatch.setenv("DATABASE_URL", test_url)

    with (
        YahooClient(transport=httpx.MockTransport(handler)) as yahoo,
        caplog.at_level("WARNING"),
    ):
        outcome = run_job(
            db_conn,
            "sync_us_daily",
            "2026-12-12",
            lambda: sync_us_daily(
                db_conn,
                yahoo=yahoo,
                now=datetime(2026, 12, 12, 0, 30, tzinfo=UTC),
                sleep=lambda _s: None,
            ),
        )

    assert outcome.status == "partial"
    assert outcome.rows == 3
    assert outcome.detail["symbols_failed"] == ["BAD.US"]
    assert "BAD.US" in caplog.text
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1d WHERE symbol = 'AAPL.US'").fetchone() == (
        3,
    )
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1d WHERE symbol = 'BAD.US'").fetchone() == (
        0,
    )
    job_row = db_conn.execute(
        "SELECT status, rows FROM job_runs WHERE job = 'sync_us_daily' ORDER BY id DESC LIMIT 1"
    ).fetchone()
    assert job_row == ("partial", 3)


@pytest.mark.db
def test_sync_us_daily_crash_midway_leaves_zero_partial_rows_for_crashing_symbol(
    db_conn: psycopg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed_us_instruments(
        db_conn,
        ("AAPL.US", "NASDAQ", "stock"),
        ("NVDA.US", "NASDAQ", "stock"),
    )
    aapl_payload = _load_fixture("chart_aapl_1d.json")
    nvda_payload = _load_fixture("chart_nvda_events_1d.json")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/NVDA"):
            return httpx.Response(200, json=nvda_payload)
        return httpx.Response(200, json=aapl_payload)

    real_upsert = us_daily_module.upsert_daily_bars

    def crashing_upsert(conn: psycopg.Connection, bars: Sequence[Any]) -> int:
        if bars and bars[0].symbol == "NVDA.US":
            # Write one row inside the per-symbol transaction, then crash before commit.
            real_upsert(conn, bars[:1])
            raise RuntimeError("simulated-mid-symbol-crash")
        return real_upsert(conn, bars)

    monkeypatch.setattr(us_daily_module, "upsert_daily_bars", crashing_upsert)

    with (
        YahooClient(transport=httpx.MockTransport(handler)) as yahoo,
        pytest.raises(RuntimeError, match="simulated-mid-symbol-crash"),
    ):
        sync_us_daily(
            db_conn,
            yahoo=yahoo,
            now=datetime(2026, 12, 12, 0, 30, tzinfo=UTC),
            sleep=lambda _s: None,
        )

    db_conn.rollback()
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1d WHERE symbol = 'AAPL.US'").fetchone() == (
        3,
    )
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1d WHERE symbol = 'NVDA.US'").fetchone() == (
        0,
    )


@pytest.mark.db
def test_sync_us_daily_backfills_missing_15m_delayed_bars_for_previous_session(
    db_conn: psycopg.Connection,
) -> None:
    _seed_us_instruments(db_conn, ("AAPL.US", "NASDAQ", "stock"))
    prev_day = date(2026, 12, 11)
    opens_at = datetime(2026, 12, 11, 9, 30, tzinfo=ET).astimezone(UTC)
    closes_at = datetime(2026, 12, 11, 16, 0, tzinfo=ET).astimezone(UTC)
    upsert_market_calendar(
        db_conn,
        [MarketCalendarRow("us", prev_day, True, opens_at, closes_at, "test")],
    )
    # Seed 1 bar already stored at 15:15 ET; 15:30 and 15:45 ET bars are missing.
    t_1515 = datetime(2026, 12, 11, 15, 15, tzinfo=ET).astimezone(UTC)
    t_1530 = datetime(2026, 12, 11, 15, 30, tzinfo=ET).astimezone(UTC)
    t_1545 = datetime(2026, 12, 11, 15, 45, tzinfo=ET).astimezone(UTC)
    db_conn.execute(
        "INSERT INTO ohlcv_15m_delayed (symbol, ts, open, high, low, close, volume) "
        "VALUES ('AAPL.US', %s, 33800, 33900, 33750, 33850, 1000)",
        (t_1515,),
    )
    db_conn.commit()

    alpaca = _FakeAlpacaClient(
        {
            "AAPL.US": [
                AlpacaBar(t_1515, 33800, 33900, 33750, 33850, 1000),
                AlpacaBar(t_1530, 33850, 33950, 33810, 33900, 1200),
                AlpacaBar(t_1545, 33900, 34000, 33860, 33865, 1500),
            ]
        }
    )
    aapl_payload = _load_fixture("chart_aapl_1d.json")

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=aapl_payload)

    with YahooClient(transport=httpx.MockTransport(handler)) as yahoo:
        outcome = sync_us_daily(
            db_conn,
            yahoo=yahoo,
            now=datetime(2026, 12, 12, 0, 30, tzinfo=UTC),
            sleep=lambda _s: None,
            alpaca_client=alpaca,
        )

    assert outcome.status == "success"
    assert outcome.detail["delayed_bars_written"] == 2
    assert len(alpaca.calls) == 1
    assert alpaca.calls[0][0] == ["AAPL.US"]
    assert alpaca.calls[0][2] == opens_at
    assert alpaca.calls[0][3] == closes_at

    stored_ts = [
        row[0]
        for row in db_conn.execute(
            "SELECT ts FROM ohlcv_15m_delayed WHERE symbol = 'AAPL.US' ORDER BY ts"
        ).fetchall()
    ]
    assert stored_ts == [t_1515, t_1530, t_1545]
    # Also verify CLI parser recognizes `sync-us-daily`.
    parsed = cli._parse_args(["sync-us-daily"])
    assert parsed.command == "sync-us-daily"


class _FailingAlpacaClient:
    def __init__(self, exc: Exception) -> None:
        self._exc = exc

    async def bars(
        self,
        symbols: Sequence[str],
        timeframe: str,
        start: datetime,
        end: datetime,
        feed: str = "sip",
    ) -> dict[str, list[AlpacaBar]]:
        del symbols, timeframe, start, end, feed
        raise self._exc


def _seed_prev_us_session(db_conn: psycopg.Connection) -> None:
    prev_day = date(2026, 12, 11)
    opens_at = datetime(2026, 12, 11, 9, 30, tzinfo=ET).astimezone(UTC)
    closes_at = datetime(2026, 12, 11, 16, 0, tzinfo=ET).astimezone(UTC)
    upsert_market_calendar(
        db_conn,
        [MarketCalendarRow("us", prev_day, True, opens_at, closes_at, "test")],
    )


@pytest.mark.db
@pytest.mark.parametrize(
    ("mode", "expected_delayed_prefix"),
    [
        ("auth_error", "failed:"),
        ("unavailable", "failed"),
        ("partial", "partial"),
        ("psycopg_error", "failed:"),
    ],
)
def test_sync_us_daily_delayed_backfill_failure_marks_partial_and_logs_warning(
    db_conn: psycopg.Connection,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    mode: str,
    expected_delayed_prefix: str,
) -> None:
    _seed_us_instruments(db_conn, ("AAPL.US", "NASDAQ", "stock"))
    _seed_prev_us_session(db_conn)
    aapl_payload = _load_fixture("chart_aapl_1d.json")

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=aapl_payload)

    alpaca: Any
    if mode == "auth_error":
        alpaca = _FailingAlpacaClient(SourceAuthError("invalid alpaca credentials"))
    elif mode == "unavailable":
        alpaca = _FailingAlpacaClient(SourceUnavailable("alpaca 503"))
    elif mode == "partial":
        alpaca = _FakeAlpacaClient({})

        async def _partial_backfill(*_args: Any, **_kwargs: Any) -> PollOutcome:
            return PollOutcome(
                status="partial",
                requested=2,
                bars_fetched=1,
                bars_written=1,
                symbols_ok=1,
                symbols_failed=1,
                market_status="closed",
            )

        monkeypatch.setattr(us_daily_module, "backfill_delayed_session", _partial_backfill)
    else:
        alpaca = _FakeAlpacaClient({})

        async def _db_error_backfill(*_args: Any, **_kwargs: Any) -> PollOutcome:
            raise psycopg.OperationalError("simulated delayed db error")

        monkeypatch.setattr(us_daily_module, "backfill_delayed_session", _db_error_backfill)

    with (
        YahooClient(transport=httpx.MockTransport(handler)) as yahoo,
        caplog.at_level("WARNING", logger="gemtrade_data.jobs.us_daily"),
    ):
        outcome = run_job(
            db_conn,
            "sync_us_daily",
            f"2026-12-12-{mode}",
            lambda: sync_us_daily(
                db_conn,
                yahoo=yahoo,
                now=datetime(2026, 12, 12, 0, 30, tzinfo=UTC),
                sleep=lambda _s: None,
                alpaca_client=alpaca,
            ),
        )

    assert outcome.status == "partial"
    assert outcome.rows == 3
    assert str(outcome.detail["delayed_status"]).startswith(expected_delayed_prefix)
    us_daily_warnings = [
        rec.getMessage()
        for rec in caplog.records
        if rec.name == "gemtrade_data.jobs.us_daily" and rec.levelname == "WARNING"
    ]
    assert us_daily_warnings, f"expected warning from gemtrade_data.jobs.us_daily for mode={mode}"
    job_row = db_conn.execute(
        "SELECT status, rows FROM job_runs WHERE job = 'sync_us_daily' ORDER BY id DESC LIMIT 1"
    ).fetchone()
    assert job_row == ("partial", 3)


@pytest.mark.db
def test_sync_us_daily_rejects_non_usd_and_missing_currency_charts(
    db_conn: psycopg.Connection,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _seed_us_instruments(
        db_conn,
        ("AAPL.US", "NASDAQ", "stock"),
        ("GBP.US", "NYSE", "stock"),
        ("NOCURR.US", "NYSE", "stock"),
    )
    aapl_payload = _load_fixture("chart_aapl_1d.json")
    gbp_payload = json.loads(json.dumps(aapl_payload))
    gbp_payload["chart"]["result"][0]["meta"]["currency"] = "GBp"
    nocorr_payload = json.loads(json.dumps(aapl_payload))
    nocorr_payload["chart"]["result"][0]["meta"].pop("currency", None)

    def handler(request: httpx.Request) -> httpx.Response:
        sym = request.url.path.rsplit("/", 1)[-1]
        if sym == "GBP":
            return httpx.Response(200, json=gbp_payload)
        if sym == "NOCURR":
            return httpx.Response(200, json=nocorr_payload)
        return httpx.Response(200, json=aapl_payload)

    with (
        YahooClient(transport=httpx.MockTransport(handler)) as yahoo,
        caplog.at_level("WARNING", logger="gemtrade_data.jobs.us_daily"),
    ):
        outcome = sync_us_daily(
            db_conn,
            yahoo=yahoo,
            now=datetime(2026, 12, 12, 0, 30, tzinfo=UTC),
            sleep=lambda _s: None,
        )

    assert outcome.status == "partial"
    assert outcome.rows == 3
    assert outcome.detail["symbols_ok"] == 1
    assert outcome.detail["symbols_failed"] == ["GBP.US", "NOCURR.US"]
    assert "GBP.US" in caplog.text
    assert "NOCURR.US" in caplog.text
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1d WHERE symbol = 'AAPL.US'").fetchone() == (
        3,
    )
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1d WHERE symbol = 'GBP.US'").fetchone() == (
        0,
    )
    assert db_conn.execute(
        "SELECT count(*) FROM ohlcv_1d WHERE symbol = 'NOCURR.US'"
    ).fetchone() == (0,)


@pytest.mark.db
def test_sync_us_daily_empty_daily_bars_logs_warning_with_symbol_yahoo_and_start_date(
    db_conn: psycopg.Connection,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _seed_us_instruments(
        db_conn,
        ("AAPL.US", "NASDAQ", "stock"),
        ("GSPC.US", "INDEX", "index"),
    )
    aapl_payload = _load_fixture("chart_aapl_1d.json")
    empty_gspc_payload = json.loads(json.dumps(_load_fixture("chart_gspc_1d.json")))
    empty_gspc_payload["chart"]["result"][0]["timestamp"] = []
    empty_gspc_payload["chart"]["result"][0]["indicators"]["quote"] = [{}]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.rsplit("/", 1)[-1] == "^GSPC":
            return httpx.Response(200, json=empty_gspc_payload)
        return httpx.Response(200, json=aapl_payload)

    with (
        YahooClient(transport=httpx.MockTransport(handler)) as yahoo,
        caplog.at_level("WARNING", logger="gemtrade_data.jobs.us_daily"),
    ):
        outcome = sync_us_daily(
            db_conn,
            yahoo=yahoo,
            now=datetime(2026, 12, 12, 0, 30, tzinfo=UTC),
            sleep=lambda _s: None,
        )

    assert outcome.status == "success"
    assert outcome.detail["symbols_empty"] == ["GSPC.US"]
    us_daily_warnings = [
        rec.getMessage()
        for rec in caplog.records
        if rec.name == "gemtrade_data.jobs.us_daily" and rec.levelname == "WARNING"
    ]
    assert any(
        "GSPC.US" in msg and "^GSPC" in msg and "2021-12-12" in msg for msg in us_daily_warnings
    ), f"expected warning containing symbol, yahoo_sym, and start_date; got {us_daily_warnings!r}"
