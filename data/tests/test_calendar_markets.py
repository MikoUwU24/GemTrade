import datetime
import os
from pathlib import Path

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, SAFE_DATABASE_NAME, TRUNCATE_SQL

from gemtrade_data import cli
from gemtrade_data.jobs.calendar_markets import (
    MARKET_CALENDAR_CODES,
    US_CALENDAR_SOURCE,
    US_MARKET,
    MarketCalendarRow,
    build_market_calendar,
    build_us_calendar,
    sync_market_calendar,
    sync_us_calendar,
)

UTC = datetime.UTC


def test_build_us_calendar_returns_all_days_with_early_close_and_holidays() -> None:
    start = datetime.date(2026, 11, 23)
    end = datetime.date(2026, 12, 31)

    rows = build_us_calendar(start, end)
    by_date = {row.date: row for row in rows}

    assert len(rows) == (end - start).days + 1
    assert set(by_date) == {
        start + datetime.timedelta(days=offset) for offset in range((end - start).days + 1)
    }
    assert all(row.market == US_MARKET and row.source == US_CALENDAR_SOURCE for row in rows)

    thanksgiving = by_date[datetime.date(2026, 11, 26)]
    assert thanksgiving.is_trading_day is False
    assert thanksgiving.opens_at is None
    assert thanksgiving.closes_at is None

    black_friday = by_date[datetime.date(2026, 11, 27)]
    assert black_friday.is_trading_day is True
    assert black_friday.opens_at == datetime.datetime(2026, 11, 27, 14, 30, tzinfo=UTC)
    assert black_friday.closes_at == datetime.datetime(2026, 11, 27, 18, 0, tzinfo=UTC)

    christmas = by_date[datetime.date(2026, 12, 25)]
    assert christmas.is_trading_day is False
    assert christmas.opens_at is None
    assert christmas.closes_at is None

    saturday = by_date[datetime.date(2026, 11, 28)]
    assert saturday.is_trading_day is False
    assert saturday.opens_at is None
    assert saturday.closes_at is None

    normal_est = by_date[datetime.date(2026, 11, 23)]
    assert normal_est.is_trading_day is True
    assert normal_est.opens_at == datetime.datetime(2026, 11, 23, 14, 30, tzinfo=UTC)
    assert normal_est.closes_at == datetime.datetime(2026, 11, 23, 21, 0, tzinfo=UTC)


def test_build_us_calendar_summer_dst_hours() -> None:
    rows = build_us_calendar(datetime.date(2026, 7, 1), datetime.date(2026, 7, 7))
    by_date = {row.date: row for row in rows}

    july_first = by_date[datetime.date(2026, 7, 1)]
    assert july_first.is_trading_day is True
    assert july_first.opens_at == datetime.datetime(2026, 7, 1, 13, 30, tzinfo=UTC)
    assert july_first.closes_at == datetime.datetime(2026, 7, 1, 20, 0, tzinfo=UTC)

    independence_day_observed = by_date[datetime.date(2026, 7, 3)]
    assert independence_day_observed.is_trading_day is False
    assert independence_day_observed.opens_at is None
    assert independence_day_observed.closes_at is None


def test_build_us_calendar_empty_when_start_after_end() -> None:
    assert build_us_calendar(datetime.date(2026, 12, 2), datetime.date(2026, 12, 1)) == []


def test_cli_build_calendar_market_argument_defaults_to_vn() -> None:
    vn_args = cli._parse_args(["build-calendar", "--start", "2026-11-23"])
    assert vn_args.market == "vn"

    us_args = cli._parse_args(["build-calendar", "--market", "us"])
    assert us_args.market == "us"
    assert us_args.start is None

    with pytest.raises(SystemExit):
        cli._parse_args(["build-calendar"])


@pytest.mark.db
def test_sync_us_calendar_upsert_is_idempotent(db_conn: psycopg.Connection) -> None:
    start = datetime.date(2026, 11, 23)
    end = datetime.date(2026, 12, 31)
    expected_rows = (end - start).days + 1

    # Seed a VN row on the same date to verify market partition isolation.
    db_conn.execute(
        "INSERT INTO trading_calendar (market, date, is_trading_day, source) "
        "VALUES ('vn', %s, false, 'vn_test')",
        (datetime.date(2026, 11, 27),),
    )

    first = sync_us_calendar(db_conn, start=start, end=end)
    second = sync_us_calendar(db_conn, start=start, end=end)

    assert first.status == "success"
    assert first.rows == expected_rows
    assert second.rows == expected_rows

    count_row = db_conn.execute(
        "SELECT count(*) FROM trading_calendar WHERE market = 'us' AND date BETWEEN %s AND %s",
        (start, end),
    ).fetchone()
    assert count_row == (expected_rows,)

    early_close = db_conn.execute(
        "SELECT is_trading_day, opens_at, closes_at, source "
        "FROM trading_calendar WHERE market = 'us' AND date = %s",
        (datetime.date(2026, 11, 27),),
    ).fetchone()
    assert early_close == (
        True,
        datetime.datetime(2026, 11, 27, 14, 30, tzinfo=UTC),
        datetime.datetime(2026, 11, 27, 18, 0, tzinfo=UTC),
        "exchange_calendars",
    )

    thanksgiving = db_conn.execute(
        "SELECT is_trading_day, opens_at, closes_at "
        "FROM trading_calendar WHERE market = 'us' AND date = %s",
        (datetime.date(2026, 11, 26),),
    ).fetchone()
    assert thanksgiving == (False, None, None)

    vn_preserved = db_conn.execute(
        "SELECT is_trading_day, source FROM trading_calendar WHERE market = 'vn' AND date = %s",
        (datetime.date(2026, 11, 27),),
    ).fetchone()
    assert vn_preserved == (False, "vn_test")


@pytest.mark.db
def test_cli_build_calendar_us_writes_to_test_db(
    db_conn: psycopg.Connection, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    test_url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    db_conn.commit()
    monkeypatch.setenv("DATABASE_URL", test_url)
    monkeypatch.setenv("BRONZE_URI", str(tmp_path))
    monkeypatch.setenv("GOLD_URI", f"file://{tmp_path / 'gold'}")

    try:
        exit_code = cli.main(
            [
                "build-calendar",
                "--market",
                "us",
                "--start",
                "2026-11-23",
                "--end",
                "2026-11-30",
            ]
        )
        assert exit_code == 0
        row = db_conn.execute(
            "SELECT is_trading_day, closes_at FROM trading_calendar "
            "WHERE market = 'us' AND date = %s",
            (datetime.date(2026, 11, 27),),
        ).fetchone()
        assert row == (True, datetime.datetime(2026, 11, 27, 18, 0, tzinfo=UTC))
    finally:
        db_conn.rollback()
        db_name = db_conn.execute("SELECT current_database()").fetchone()
        if db_name is not None and db_name[0] == SAFE_DATABASE_NAME:
            db_conn.execute(TRUNCATE_SQL)
            db_conn.commit()
        db_conn.commit()


def test_market_calendar_codes_cover_all_international_markets() -> None:
    assert MARKET_CALENDAR_CODES == {
        "us": "XNYS",
        "xetra": "XETR",
        "lse": "XLON",
        "paris": "XPAR",
        "tse": "XTKS",
    }


def test_build_market_calendar_tse_includes_lunch_break_and_1530_close() -> None:
    rows = build_market_calendar("tse", datetime.date(2026, 12, 1), datetime.date(2026, 12, 4))
    assert len(rows) == 4
    for row in rows:
        assert row.market == "tse"
        assert row.is_trading_day is True
        assert row.opens_at == datetime.datetime(2026, 12, row.date.day, 0, 0, tzinfo=UTC)
        assert row.break_starts_at == datetime.datetime(2026, 12, row.date.day, 2, 30, tzinfo=UTC)
        assert row.break_ends_at == datetime.datetime(2026, 12, row.date.day, 3, 30, tzinfo=UTC)
        assert row.closes_at == datetime.datetime(2026, 12, row.date.day, 6, 30, tzinfo=UTC)


def _rows_by_date(
    market: str, start: datetime.date, end: datetime.date
) -> dict[datetime.date, MarketCalendarRow]:
    return {row.date: row for row in build_market_calendar(market, start, end)}


def test_build_market_calendar_xetra_lse_paris_hours_and_christmas_eve() -> None:
    xetra_rows = _rows_by_date("xetra", datetime.date(2026, 12, 1), datetime.date(2026, 12, 24))
    xetra_dec1 = xetra_rows[datetime.date(2026, 12, 1)]
    assert xetra_dec1.is_trading_day is True
    assert xetra_dec1.opens_at == datetime.datetime(2026, 12, 1, 8, 0, tzinfo=UTC)
    assert xetra_dec1.closes_at == datetime.datetime(2026, 12, 1, 16, 30, tzinfo=UTC)
    assert xetra_dec1.break_starts_at is None
    assert xetra_dec1.break_ends_at is None

    xetra_eve = xetra_rows[datetime.date(2026, 12, 24)]
    assert xetra_eve.is_trading_day is False
    assert xetra_eve.opens_at is None
    assert xetra_eve.closes_at is None
    assert xetra_eve.break_starts_at is None
    assert xetra_eve.break_ends_at is None

    lse_rows = _rows_by_date("lse", datetime.date(2026, 12, 24), datetime.date(2026, 12, 24))
    lse_eve = lse_rows[datetime.date(2026, 12, 24)]
    assert lse_eve.is_trading_day is True
    assert lse_eve.opens_at == datetime.datetime(2026, 12, 24, 8, 0, tzinfo=UTC)
    assert lse_eve.closes_at == datetime.datetime(2026, 12, 24, 12, 30, tzinfo=UTC)
    assert lse_eve.break_starts_at is None
    assert lse_eve.break_ends_at is None

    paris_rows = _rows_by_date("paris", datetime.date(2026, 12, 1), datetime.date(2026, 12, 24))
    paris_dec1 = paris_rows[datetime.date(2026, 12, 1)]
    assert paris_dec1.opens_at == datetime.datetime(2026, 12, 1, 8, 0, tzinfo=UTC)
    assert paris_dec1.closes_at == datetime.datetime(2026, 12, 1, 16, 30, tzinfo=UTC)
    assert paris_dec1.break_starts_at is None
    paris_eve = paris_rows[datetime.date(2026, 12, 24)]
    assert paris_eve.is_trading_day is True
    assert paris_eve.closes_at == datetime.datetime(2026, 12, 24, 13, 5, tzinfo=UTC)


def test_build_market_calendar_rejects_unknown_market() -> None:
    with pytest.raises(ValueError, match="Unknown market"):
        build_market_calendar("vn", datetime.date(2026, 12, 1), datetime.date(2026, 12, 2))


def test_cli_build_calendar_accepts_eu_jp_markets() -> None:
    for market in ("xetra", "lse", "paris", "tse"):
        args = cli._parse_args(["build-calendar", "--market", market])
        assert args.market == market
        assert args.start is None


@pytest.mark.db
def test_sync_market_calendar_persists_tse_break_and_preserves_vn(
    db_conn: psycopg.Connection,
) -> None:
    db_conn.execute(
        "INSERT INTO trading_calendar (market, date, is_trading_day, source) "
        "VALUES ('vn', %s, false, 'vn_test')",
        (datetime.date(2026, 12, 1),),
    )
    outcome = sync_market_calendar(
        db_conn,
        "tse",
        start=datetime.date(2026, 12, 1),
        end=datetime.date(2026, 12, 4),
    )
    assert outcome.status == "success"
    assert outcome.rows == 4

    tse_row = db_conn.execute(
        "SELECT is_trading_day, opens_at, break_starts_at, break_ends_at, closes_at, source "
        "FROM trading_calendar WHERE market = 'tse' AND date = %s",
        (datetime.date(2026, 12, 1),),
    ).fetchone()
    assert tse_row == (
        True,
        datetime.datetime(2026, 12, 1, 0, 0, tzinfo=UTC),
        datetime.datetime(2026, 12, 1, 2, 30, tzinfo=UTC),
        datetime.datetime(2026, 12, 1, 3, 30, tzinfo=UTC),
        datetime.datetime(2026, 12, 1, 6, 30, tzinfo=UTC),
        "exchange_calendars",
    )

    vn_row = db_conn.execute(
        "SELECT is_trading_day, source FROM trading_calendar WHERE market = 'vn' AND date = %s",
        (datetime.date(2026, 12, 1),),
    ).fetchone()
    assert vn_row == (False, "vn_test")


@pytest.mark.db
def test_cli_build_calendar_tse_writes_break_columns(
    db_conn: psycopg.Connection, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    test_url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    db_conn.commit()
    monkeypatch.setenv("DATABASE_URL", test_url)
    monkeypatch.setenv("BRONZE_URI", str(tmp_path))
    monkeypatch.setenv("GOLD_URI", f"file://{tmp_path / 'gold'}")

    try:
        exit_code = cli.main(
            [
                "build-calendar",
                "--market",
                "tse",
                "--start",
                "2026-12-01",
                "--end",
                "2026-12-02",
            ]
        )
        assert exit_code == 0
        row = db_conn.execute(
            "SELECT break_starts_at, break_ends_at, closes_at FROM trading_calendar "
            "WHERE market = 'tse' AND date = %s",
            (datetime.date(2026, 12, 1),),
        ).fetchone()
        assert row == (
            datetime.datetime(2026, 12, 1, 2, 30, tzinfo=UTC),
            datetime.datetime(2026, 12, 1, 3, 30, tzinfo=UTC),
            datetime.datetime(2026, 12, 1, 6, 30, tzinfo=UTC),
        )
    finally:
        db_conn.rollback()
        db_name = db_conn.execute("SELECT current_database()").fetchone()
        if db_name is not None and db_name[0] == SAFE_DATABASE_NAME:
            db_conn.execute(TRUNCATE_SQL)
            db_conn.commit()
        db_conn.commit()
