from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, date, datetime, time
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import psycopg
import pytest
from conftest import TRUNCATE_SQL

from gemtrade_data.international.yahoo_client import YahooClient
from gemtrade_data.jobs.international_daily import sync_international_daily
from gemtrade_data.jobs.us_corporate_actions import market_dividend_units

RUN_NOW = datetime(2031, 3, 4, 17, 30, tzinfo=UTC)
NEXT_RUN = datetime(2031, 3, 5, 17, 30, tzinfo=UTC)
NO_SLEEP: list[float] = []


def _ts(day: date, tz: str) -> int:
    return int(datetime.combine(day, time(9, 0), tzinfo=ZoneInfo(tz)).timestamp())


def _chart(
    *,
    symbol: str,
    currency: str,
    tz: str,
    closes: dict[date, float],
    events: dict[str, Any] | None = None,
) -> dict[str, Any]:
    days = sorted(closes)
    values = [closes[day] for day in days]
    result: dict[str, Any] = {
        "meta": {
            "currency": currency,
            "symbol": symbol,
            "exchangeTimezoneName": tz,
            "instrumentType": "EQUITY",
            "dataGranularity": "1d",
        },
        "timestamp": [_ts(day, tz) for day in days],
        "indicators": {
            "quote": [
                {
                    "open": values,
                    "high": values,
                    "low": values,
                    "close": values,
                    "volume": [1_000] * len(values),
                }
            ]
        },
    }
    if events is not None:
        result["events"] = events
    return {"chart": {"result": [result], "error": None}}


SAP = _chart(
    symbol="SAP.DE",
    currency="EUR",
    tz="Europe/Berlin",
    closes={date(2031, 3, 3): 231.5, date(2031, 3, 4): 233.25},
)
GDAXI = _chart(
    symbol="^GDAXI",
    currency="EUR",
    tz="Europe/Berlin",
    closes={date(2031, 3, 3): 22_810.5, date(2031, 3, 4): 22_900.75},
)
VOD = _chart(
    symbol="VOD.L",
    currency="GBp",
    tz="Europe/London",
    closes={date(2031, 3, 4): 1_234.5},
    events={
        "dividends": {
            "1": {"amount": 10.5, "date": _ts(date(2031, 3, 4), "Europe/London")},
        }
    },
)
TOYOTA = _chart(
    symbol="7203.T",
    currency="JPY",
    tz="Asia/Tokyo",
    closes={date(2024, 3, 28): 3_650.0, date(2031, 3, 4): 2_834.0},
    events={
        "splits": {
            "1": {
                "date": _ts(date(2024, 3, 28), "Asia/Tokyo"),
                "numerator": 5.0,
                "denominator": 1.0,
                "splitRatio": "5:1",
            }
        },
        "dividends": {
            "2": {"amount": 50.0, "date": _ts(date(2031, 3, 4), "Asia/Tokyo")},
        },
    },
)


@pytest.fixture(autouse=True)
def _clean_committed(db_conn: psycopg.Connection) -> Iterator[None]:
    try:
        yield
    finally:
        db_conn.rollback()
        db_conn.execute("DELETE FROM corporate_actions WHERE source = 'yahoo'")
        db_conn.execute(TRUNCATE_SQL)
        db_conn.commit()


def _seed(db_conn: psycopg.Connection, rows: list[tuple[str, str, str, int, str, str]]) -> None:
    for symbol, exchange, kind, scale, market, currency in rows:
        db_conn.execute(
            """
            INSERT INTO instruments (
              symbol, exchange, name, kind, price_scale, status, market, currency
            )
            VALUES (%s, %s, %s, %s, %s, 'listed', %s, %s)
            """,
            (symbol, exchange, symbol, kind, scale, market, currency),
        )
    db_conn.commit()


def _client(payloads: dict[str, dict[str, Any]], seen: list[httpx.Request]) -> YahooClient:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=payloads[request.url.path.rsplit("/", 1)[-1]])

    return YahooClient(transport=httpx.MockTransport(handler))


@pytest.mark.db
def test_first_run_loads_five_years_of_stock_and_benchmark_then_resumes(
    db_conn: psycopg.Connection,
) -> None:
    _seed(
        db_conn,
        [
            ("SAP.DE", "XETRA", "stock", 2, "xetra", "EUR"),
            ("GDAXI.DE", "INDEX", "index", 2, "xetra", "EUR"),
        ],
    )
    seen: list[httpx.Request] = []
    with _client({"SAP.DE": SAP, "^GDAXI": GDAXI}, seen) as yahoo:
        first = sync_international_daily(
            db_conn, market="xetra", yahoo=yahoo, now=RUN_NOW, sleep=NO_SLEEP.append
        )

    assert first.status == "success"
    assert first.rows == 4
    assert sorted(req.url.path.rsplit("/", 1)[-1] for req in seen) == ["SAP.DE", "^GDAXI"]
    for req in seen:
        period1 = datetime.fromtimestamp(int(req.url.params["period1"]), tz=UTC).date()
        assert period1 == date(2026, 3, 4)
    rows = db_conn.execute(
        "SELECT symbol, date, close, source FROM ohlcv_1d ORDER BY symbol, date"
    ).fetchall()
    assert rows == [
        ("GDAXI.DE", date(2031, 3, 3), 2_281_050, "yahoo"),
        ("GDAXI.DE", date(2031, 3, 4), 2_290_075, "yahoo"),
        ("SAP.DE", date(2031, 3, 3), 23_150, "yahoo"),
        ("SAP.DE", date(2031, 3, 4), 23_325, "yahoo"),
    ]

    seen.clear()
    with _client({"SAP.DE": SAP, "^GDAXI": GDAXI}, seen) as yahoo:
        second = sync_international_daily(
            db_conn, market="xetra", yahoo=yahoo, now=NEXT_RUN, sleep=NO_SLEEP.append
        )
    assert second.status == "success"
    assert second.rows == 2  # only 2031-03-04, the last stored day, is rewritten
    for req in seen:
        period1 = datetime.fromtimestamp(int(req.url.params["period1"]), tz=UTC).date()
        assert period1 == date(2031, 3, 4)


@pytest.mark.db
def test_lse_pence_close_and_dividend_land_in_hundredths_of_a_penny(
    db_conn: psycopg.Connection,
) -> None:
    _seed(db_conn, [("VOD.L", "LSE", "stock", 2, "lse", "GBP")])
    with _client({"VOD.L": VOD}, []) as yahoo:
        outcome = sync_international_daily(
            db_conn, market="lse", yahoo=yahoo, now=RUN_NOW, sleep=NO_SLEEP.append
        )

    assert outcome.status == "success"
    assert db_conn.execute("SELECT close FROM ohlcv_1d WHERE symbol = 'VOD.L'").fetchone() == (
        123_450,
    )
    dividend = db_conn.execute(
        "SELECT ex_date, payment_date, cash_per_share, cash_per_share_scale "
        "FROM corporate_actions WHERE symbol = 'VOD.L'"
    ).fetchone()
    assert dividend == (date(2031, 3, 4), date(2031, 3, 11), 1_050, 2)


@pytest.mark.db
def test_lse_line_quoted_in_dollars_stores_cents_and_a_cent_dividend(
    db_conn: psycopg.Connection,
) -> None:
    compass = _chart(
        symbol="CPG.L",
        currency="USD",
        tz="Europe/London",
        closes={date(2031, 3, 4): 36.33},
        events={
            "dividends": {
                "1": {"amount": 0.255, "date": _ts(date(2031, 3, 4), "Europe/London")},
            }
        },
    )
    _seed(db_conn, [("CPG.L", "LSE", "stock", 2, "lse", "USD")])
    with _client({"CPG.L": compass}, []) as yahoo:
        outcome = sync_international_daily(
            db_conn, market="lse", yahoo=yahoo, now=RUN_NOW, sleep=NO_SLEEP.append
        )

    assert outcome.status == "success"
    assert db_conn.execute("SELECT close FROM ohlcv_1d WHERE symbol = 'CPG.L'").fetchone() == (
        3_633,
    )
    dividend = db_conn.execute(
        "SELECT cash_per_share::numeric / 10 ^ cash_per_share_scale"
        " FROM corporate_actions WHERE symbol = 'CPG.L'"
    ).fetchone()
    assert dividend is not None
    assert float(dividend[0]) == 25.5


@pytest.mark.db
def test_tse_split_and_yen_dividend_are_recorded(db_conn: psycopg.Connection) -> None:
    _seed(db_conn, [("7203.T", "TSE", "stock", 1, "tse", "JPY")])
    with _client({"7203.T": TOYOTA}, []) as yahoo:
        outcome = sync_international_daily(
            db_conn, market="tse", yahoo=yahoo, now=RUN_NOW, sleep=NO_SLEEP.append
        )

    assert outcome.status == "success"
    assert db_conn.execute(
        "SELECT close FROM ohlcv_1d WHERE symbol = '7203.T' AND date = '2031-03-04'"
    ).fetchone() == (28_340,)
    events = db_conn.execute(
        "SELECT kind, ex_date, ratio_numerator, ratio_denominator, cash_per_share "
        "FROM corporate_actions WHERE symbol = '7203.T' ORDER BY ex_date"
    ).fetchall()
    assert events == [
        ("split", date(2024, 3, 28), 5, 1, None),
        ("cash_dividend", date(2031, 3, 4), None, None, 5_000),
    ]


@pytest.mark.db
def test_pound_quoted_lse_stock_is_refused_and_other_symbols_still_sync(
    db_conn: psycopg.Connection,
) -> None:
    pounds = _chart(
        symbol="BP.L", currency="GBP", tz="Europe/London", closes={date(2031, 3, 4): 4.5}
    )
    _seed(
        db_conn,
        [("BP.L", "LSE", "stock", 2, "lse", "GBP"), ("VOD.L", "LSE", "stock", 2, "lse", "GBP")],
    )
    with _client({"BP.L": pounds, "VOD.L": VOD}, []) as yahoo:
        outcome = sync_international_daily(
            db_conn, market="lse", yahoo=yahoo, now=RUN_NOW, sleep=NO_SLEEP.append
        )

    assert outcome.status == "partial"
    assert outcome.detail["symbols_failed"] == ["BP.L"]
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1d WHERE symbol = 'BP.L'").fetchone() == (0,)


def test_dividend_units_follow_the_chart_currency() -> None:
    assert market_dividend_units("lse", "GBp").minor_units_per_amount_unit == 1
    assert market_dividend_units("lse", "GBP").minor_units_per_amount_unit == 100
    assert market_dividend_units("tse", "JPY").minor_units_per_amount_unit == 1
    assert market_dividend_units("xetra", "EUR").minor_units_per_amount_unit == 100
    with pytest.raises(ValueError, match="does not match the paris wallet currency EUR"):
        market_dividend_units("paris", "USD")


def test_us_market_is_refused() -> None:
    with pytest.raises(ValueError, match="unsupported market 'us'"):
        sync_international_daily(None, market="us", yahoo=None)  # type: ignore[arg-type]
