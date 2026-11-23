import datetime

import psycopg
import pytest
from conftest import FakeSource

from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.db.repo import load_trading_days, replace_calendar
from gemtrade_data.jobs.calendar import build_calendar

pytestmark = pytest.mark.db


def _record(day: str) -> dict[str, object]:
    return {"date": day, "open": 10, "high": 12, "low": 9, "close": 11, "volume": 100}


def test_calendar_marks_days_with_index_bars(db_conn: psycopg.Connection) -> None:
    source = FakeSource(
        {"VNINDEX": [_record("2024-03-04"), _record("2024-03-05"), _record("2024-03-07")]}
    )
    start, end = datetime.date(2024, 3, 4), datetime.date(2024, 3, 8)

    outcome = build_calendar(db_conn, source, start, end)

    assert outcome == JobOutcome(rows=5, status="success", detail=outcome.detail)
    assert load_trading_days(db_conn, start, end) == {
        datetime.date(2024, 3, 4),
        datetime.date(2024, 3, 5),
        datetime.date(2024, 3, 7),
    }


def test_calendar_unions_indices_so_one_missing_index_bar_is_not_a_holiday(
    db_conn: psycopg.Connection,
) -> None:
    source = FakeSource(
        {
            "VNINDEX": [_record("2024-03-04"), _record("2024-03-06")],
            "VN30": [_record("2024-03-04"), _record("2024-03-05")],
            "HNXINDEX": [_record("2024-03-04"), _record("2024-03-05"), _record("2024-03-06")],
        }
    )
    start, end = datetime.date(2024, 3, 4), datetime.date(2024, 3, 8)

    outcome = build_calendar(db_conn, source, start, end)

    assert load_trading_days(db_conn, start, end) == {
        datetime.date(2024, 3, 4),
        datetime.date(2024, 3, 5),
        datetime.date(2024, 3, 6),
    }
    assert outcome.detail["index_symbols"] == ["VNINDEX", "VN30", "HNXINDEX"]


def test_calendar_uses_liquid_stocks_when_every_index_misses_a_day(
    db_conn: psycopg.Connection,
) -> None:
    source = FakeSource(
        {
            "VNINDEX": [_record("2024-03-04")],
            "FPT": [_record("2024-03-04"), _record("2024-03-05")],
        }
    )
    start, end = datetime.date(2024, 3, 4), datetime.date(2024, 3, 8)

    outcome = build_calendar(db_conn, source, start, end)

    assert load_trading_days(db_conn, start, end) == {
        datetime.date(2024, 3, 4),
        datetime.date(2024, 3, 5),
    }
    assert outcome.detail["stock_symbols"] == ["FPT", "VNM", "SSI", "ACB"]


def test_empty_index_refuses_and_keeps_calendar(db_conn: psycopg.Connection) -> None:
    start, end = datetime.date(2024, 3, 4), datetime.date(2024, 3, 8)
    replace_calendar(db_conn, start, end, {start}, "seed")
    db_conn.commit()

    with pytest.raises(
        ValueError, match="VNINDEX, VN30, HNXINDEX, FPT, VNM, SSI, ACB returned no bars"
    ):
        build_calendar(db_conn, FakeSource({}), start, end)

    assert load_trading_days(db_conn, start, end) == {start}
