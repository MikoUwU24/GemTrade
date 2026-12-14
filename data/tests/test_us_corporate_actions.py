"""RF15 (Python side): Yahoo US splits and cash dividends become `corporate_actions` rows."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
from conftest import TRUNCATE_SQL

from gemtrade_data.international.yahoo_client import YahooClient, parse_chart
from gemtrade_data.jobs import us_daily as us_daily_module
from gemtrade_data.jobs.us_corporate_actions import (
    MissingRuleSetError,
    dividend_rate_1e4,
    ingest_us_corporate_actions,
)
from gemtrade_data.jobs.us_daily import sync_us_daily

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "yahoo"
NVDA_SPLIT_EX_DATE = date(2024, 6, 10)
NVDA_EARLIER_SPLIT_EX_DATE = date(2021, 7, 20)
NVDA_DIVIDEND_EX_DATE = date(2026, 12, 2)
AAPL_DIVIDEND_EX_DATE = date(2026, 11, 12)
PAYMENT_FALLBACK_DAYS = 7
ROW_SQL = (
    "SELECT symbol, kind, ex_date, payment_date, cash_per_share, ratio_numerator,"
    " ratio_denominator, source, status, applied_at IS NOT NULL"
    " FROM corporate_actions WHERE symbol = %s ORDER BY ex_date, kind"
)


def _payload(name: str) -> dict[str, Any]:
    return dict(json.loads((FIXTURES_DIR / name).read_text(encoding="utf-8")))


@pytest.fixture(autouse=True)
def _clean_committed(db_conn: psycopg.Connection) -> Iterator[None]:
    try:
        yield
    finally:
        db_conn.rollback()
        db_conn.execute(TRUNCATE_SQL)
        db_conn.commit()


def _seed(db_conn: psycopg.Connection, *symbols: str) -> None:
    for symbol in symbols:
        db_conn.execute(
            """
            INSERT INTO instruments (
              symbol, exchange, name, kind, price_scale, status, market, currency
            )
            VALUES (%s, 'NASDAQ', %s, 'stock', 2, 'listed', 'us', 'USD')
            """,
            (symbol, symbol),
        )
    db_conn.commit()


@pytest.mark.db
def test_nvda_split_and_dividend_become_yahoo_single_source_rows(
    db_conn: psycopg.Connection,
) -> None:
    _seed(db_conn, "NVDA.US")
    chart = parse_chart(_payload("chart_nvda_events_1d.json"))

    ingest_us_corporate_actions(db_conn, symbol="NVDA.US", chart=chart)
    db_conn.commit()

    rows = db_conn.execute(ROW_SQL, ("NVDA.US",)).fetchall()
    assert rows == [
        (
            "NVDA.US",
            "split",
            NVDA_EARLIER_SPLIT_EX_DATE,
            None,
            None,
            4,
            1,
            "yahoo",
            "single_source",
            False,
        ),
        (
            "NVDA.US",
            "split",
            NVDA_SPLIT_EX_DATE,
            None,
            None,
            10,
            1,
            "yahoo",
            "single_source",
            False,
        ),
        (
            "NVDA.US",
            "cash_dividend",
            NVDA_DIVIDEND_EX_DATE,
            date(2026, 12, 9),
            2500,
            None,
            None,
            "yahoo",
            "single_source",
            False,
        ),
    ]


@pytest.mark.db
def test_aapl_dividend_is_0_27_usd_in_1e4_units_paid_seven_calendar_days_after_ex_date(
    db_conn: psycopg.Connection,
) -> None:
    _seed(db_conn, "AAPL.US")
    chart = parse_chart(_payload("chart_aapl_1d.json"))

    ingest_us_corporate_actions(db_conn, symbol="AAPL.US", chart=chart)
    db_conn.commit()

    dividends = [
        r for r in db_conn.execute(ROW_SQL, ("AAPL.US",)).fetchall() if r[1] == "cash_dividend"
    ]
    assert len(dividends) == 1
    symbol, _kind, ex_date, payment_date, rate, *_rest = dividends[0]
    assert (symbol, ex_date, rate) == ("AAPL.US", AAPL_DIVIDEND_EX_DATE, 2700)
    assert db_conn.execute(
        "SELECT cash_per_share_scale FROM corporate_actions WHERE kind = 'cash_dividend'"
    ).fetchone() == (2,)
    assert (payment_date - ex_date).days == PAYMENT_FALLBACK_DAYS


def test_dividend_rate_keeps_four_decimals_and_rounds_toward_zero() -> None:
    """I5: 0.2675 USD stays 2675 (1/10,000 USD); a fifth decimal is dropped, never rounded up."""
    assert dividend_rate_1e4(Decimal("0.2675")) == 2675
    assert dividend_rate_1e4(Decimal("0.26259")) == 2625
    assert dividend_rate_1e4(Decimal(str(0.1))) == 1000
    assert dividend_rate_1e4(Decimal("0.00009")) == 0


@pytest.mark.db
def test_rerun_neither_duplicates_nor_overwrites_applied_or_manual_rows(
    db_conn: psycopg.Connection,
) -> None:
    _seed(db_conn, "NVDA.US")
    chart = parse_chart(_payload("chart_nvda_events_1d.json"))
    ingest_us_corporate_actions(db_conn, symbol="NVDA.US", chart=chart)
    db_conn.execute(
        "UPDATE corporate_actions SET applied_at = now(), ratio_numerator = 20"
        " WHERE kind = 'split' AND ex_date = %s",
        (NVDA_SPLIT_EX_DATE,),
    )
    db_conn.execute(
        "UPDATE corporate_actions SET source = 'manual', status = 'manual', cash_per_share = 99"
        " WHERE kind = 'cash_dividend'"
    )
    db_conn.commit()

    ingest_us_corporate_actions(db_conn, symbol="NVDA.US", chart=chart)
    db_conn.commit()

    rows = db_conn.execute(ROW_SQL, ("NVDA.US",)).fetchall()
    assert len(rows) == 3
    applied = next(r for r in rows if r[2] == NVDA_SPLIT_EX_DATE)
    assert (applied[5], applied[9]) == (20, True)
    manual = next(r for r in rows if r[1] == "cash_dividend")
    assert (manual[4], manual[7], manual[8]) == (99, "manual", "manual")


@pytest.mark.db
def test_sync_us_daily_ingests_events_and_second_run_is_idempotent(
    db_conn: psycopg.Connection,
) -> None:
    _seed(db_conn, "AAPL.US")
    payload = _payload("chart_aapl_1d.json")

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=payload)

    for day in (12, 13):
        with YahooClient(transport=httpx.MockTransport(handler)) as yahoo:
            sync_us_daily(
                db_conn,
                yahoo=yahoo,
                now=datetime(2026, 12, day, 0, 30, tzinfo=UTC),
                sleep=lambda _s: None,
            )

    dividends = db_conn.execute(
        "SELECT cash_per_share, source FROM corporate_actions WHERE kind = 'cash_dividend'"
    ).fetchall()
    assert dividends == [(2700, "yahoo")]


@pytest.mark.db
def test_dividends_below_1e4_usd_and_fractional_ratios_are_skipped_with_a_warning(
    db_conn: psycopg.Connection, caplog: pytest.LogCaptureFixture
) -> None:
    _seed(db_conn, "NVDA.US")
    payload = _payload("chart_nvda_events_1d.json")
    events = payload["chart"]["result"][0]["events"]
    events["dividends"] = {"1": {"amount": 0.00004, "date": 1796221800}}
    events["splits"] = {"2": {"date": 1718026200, "numerator": 1.5, "denominator": 1.0}}

    with caplog.at_level("WARNING"):
        ingest_us_corporate_actions(db_conn, symbol="NVDA.US", chart=parse_chart(payload))
    db_conn.commit()

    assert db_conn.execute("SELECT count(*) FROM corporate_actions").fetchone() == (0,)
    assert "NVDA.US" in caplog.text


def _sync_once(db_conn: psycopg.Connection, payload: dict[str, Any]) -> Any:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=payload)

    with YahooClient(transport=httpx.MockTransport(handler)) as yahoo:
        return sync_us_daily(
            db_conn,
            yahoo=yahoo,
            now=datetime(2026, 12, 12, 0, 30, tzinfo=UTC),
            sleep=lambda _s: None,
        )


@pytest.mark.db
def test_missing_corporate_us_rule_set_fails_only_that_symbol_and_rolls_back_its_bars(
    db_conn: psycopg.Connection,
) -> None:
    _seed(db_conn, "AAPL.US")
    db_conn.execute("DELETE FROM market_rule_sets WHERE scope = 'CORPORATE_US'")
    db_conn.commit()
    try:
        chart = parse_chart(_payload("chart_aapl_1d.json"))
        with pytest.raises(MissingRuleSetError):
            ingest_us_corporate_actions(db_conn, symbol="AAPL.US", chart=chart)
        db_conn.rollback()
        outcome = _sync_once(db_conn, _payload("chart_aapl_1d.json"))
        assert outcome.status == "failed"
        assert outcome.detail["symbols_failed"] == ["AAPL.US"]
        assert db_conn.execute("SELECT count(*) FROM ohlcv_1d").fetchone() == (0,)
    finally:
        db_conn.rollback()
        db_conn.execute(
            "INSERT INTO market_rule_sets (scope, effective_from, params) VALUES"
            " ('CORPORATE_US', '2000-01-01',"
            ' \'{"cashPaymentFallbackDays": 7, "primarySource": "yahoo"}\')'
        )
        db_conn.commit()


@pytest.mark.db
def test_programming_errors_in_ingest_are_not_swallowed_as_symbol_failures(
    db_conn: psycopg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed(db_conn, "AAPL.US")

    def broken(*_args: object, **_kwargs: object) -> None:
        raise KeyError("bug")

    monkeypatch.setattr(us_daily_module, "ingest_us_corporate_actions", broken)
    with pytest.raises(KeyError):
        _sync_once(db_conn, _payload("chart_aapl_1d.json"))
