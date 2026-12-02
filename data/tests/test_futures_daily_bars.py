import datetime
import logging

import psycopg
import pytest

from gemtrade_data.db.repo import replace_calendar, upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.jobs.entrypoints import (
    QualityCounts,
    check_ohlcv_quality,
    compute_indicators,
    indicator_row_gap,
)
from gemtrade_data.jobs.futures_daily_bars import (
    SOURCE_NAME,
    FuturesDailyReport,
    build_futures_daily_bars,
)

pytestmark = pytest.mark.db

VN_TZ = datetime.timezone(datetime.timedelta(hours=7))
TRADING_DATE = datetime.date(2030, 3, 11)
NON_TRADING_DATE = datetime.date(2030, 3, 10)
SYMBOL_A = "S7DA"
SYMBOL_B = "S7DB"
SYMBOL_EXPIRED = "S7DX"
SYMBOL_STOCK = "S7ST"


def _future(symbol: str) -> InstrumentInfo:
    return InstrumentInfo(symbol, "HNX", f"VN30 Future {symbol}", "future", 1)


def _insert_1m_bars(
    conn: psycopg.Connection,
    rows: list[tuple[str, datetime.datetime, int, int, int, int, int]],
) -> None:
    with conn.cursor() as cur:
        cur.executemany(
            """
            INSERT INTO ohlcv_1m (symbol, ts, open, high, low, close, volume)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            """,
            rows,
        )


def _seed_calendar(conn: psycopg.Connection) -> None:
    replace_calendar(
        conn,
        NON_TRADING_DATE,
        TRADING_DATE + datetime.timedelta(days=1),
        {TRADING_DATE, TRADING_DATE + datetime.timedelta(days=1)},
        "test",
    )


def test_aggregates_the_days_1m_bars_into_one_daily_bar(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_future(SYMBOL_A)])
    _seed_calendar(db_conn)
    _insert_1m_bars(
        db_conn,
        [
            (
                SYMBOL_A,
                datetime.datetime(2030, 3, 11, 8, 45, tzinfo=VN_TZ),
                13000,
                13050,
                12980,
                13020,
                100,
            ),
            (
                SYMBOL_A,
                datetime.datetime(2030, 3, 11, 9, 0, tzinfo=VN_TZ),
                13020,
                13150,
                12950,
                13100,
                250,
            ),
            (
                SYMBOL_A,
                datetime.datetime(2030, 3, 11, 14, 45, tzinfo=VN_TZ),
                13100,
                13120,
                13040,
                13085,
                150,
            ),
        ],
    )

    report = build_futures_daily_bars(db_conn, trading_date=TRADING_DATE)

    assert report == FuturesDailyReport(contracts=1, rows=1, without_bars=[])
    row = db_conn.execute(
        "SELECT symbol, date, open, high, low, close, volume, source "
        "FROM ohlcv_1d WHERE symbol = %s AND date = %s",
        (SYMBOL_A, TRADING_DATE),
    ).fetchone()
    assert row == (SYMBOL_A, TRADING_DATE, 13000, 13150, 12950, 13085, 500, SOURCE_NAME)


def test_ignores_1m_bars_of_the_previous_and_next_vn_date(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_future(SYMBOL_A)])
    _seed_calendar(db_conn)
    _insert_1m_bars(
        db_conn,
        [
            # 2030-03-10 16:59Z == 2030-03-10 23:59 VN (previous VN date)
            (
                SYMBOL_A,
                datetime.datetime(2030, 3, 10, 16, 59, tzinfo=datetime.UTC),
                12000,
                14000,
                11000,
                12000,
                999,
            ),
            # 2030-03-11 08:45 VN (inside trading date)
            (
                SYMBOL_A,
                datetime.datetime(2030, 3, 11, 8, 45, tzinfo=VN_TZ),
                13000,
                13100,
                12900,
                13050,
                200,
            ),
            # 2030-03-11 17:00Z == 2030-03-12 00:00 VN (next VN date, same UTC date as TRADING_DATE)
            (
                SYMBOL_A,
                datetime.datetime(2030, 3, 11, 17, 0, tzinfo=datetime.UTC),
                15000,
                16000,
                10000,
                15500,
                888,
            ),
        ],
    )

    report = build_futures_daily_bars(db_conn, trading_date=TRADING_DATE)

    assert report == FuturesDailyReport(contracts=1, rows=1, without_bars=[])
    row = db_conn.execute(
        "SELECT open, high, low, close, volume FROM ohlcv_1d WHERE symbol = %s AND date = %s",
        (SYMBOL_A, TRADING_DATE),
    ).fetchone()
    assert row == (13000, 13100, 12900, 13050, 200)


def test_rerun_leaves_one_row(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_future(SYMBOL_A)])
    _seed_calendar(db_conn)
    _insert_1m_bars(
        db_conn,
        [
            (
                SYMBOL_A,
                datetime.datetime(2030, 3, 11, 9, 0, tzinfo=VN_TZ),
                13000,
                13100,
                12950,
                13040,
                120,
            ),
        ],
    )

    first = build_futures_daily_bars(db_conn, trading_date=TRADING_DATE)
    second = build_futures_daily_bars(db_conn, trading_date=TRADING_DATE)

    assert first == second == FuturesDailyReport(contracts=1, rows=1, without_bars=[])
    rows = db_conn.execute(
        "SELECT open, high, low, close, volume FROM ohlcv_1d WHERE symbol = %s AND date = %s",
        (SYMBOL_A, TRADING_DATE),
    ).fetchall()
    assert rows == [(13000, 13100, 12950, 13040, 120)]


def test_listed_contract_without_bars_is_reported_not_written(
    db_conn: psycopg.Connection, caplog: pytest.LogCaptureFixture
) -> None:
    upsert_instruments(db_conn, [_future(SYMBOL_A), _future(SYMBOL_B), _future(SYMBOL_EXPIRED)])
    db_conn.execute(
        "UPDATE instruments SET status = 'expired' WHERE symbol = %s",
        (SYMBOL_EXPIRED,),
    )
    _seed_calendar(db_conn)
    _insert_1m_bars(
        db_conn,
        [
            (
                SYMBOL_A,
                datetime.datetime(2030, 3, 11, 9, 0, tzinfo=VN_TZ),
                13000,
                13050,
                12990,
                13010,
                50,
            ),
        ],
    )

    with caplog.at_level(logging.WARNING):
        report = build_futures_daily_bars(db_conn, trading_date=TRADING_DATE)

    assert report == FuturesDailyReport(contracts=2, rows=1, without_bars=[SYMBOL_B])
    assert any(SYMBOL_B in record.getMessage() for record in caplog.records)
    rows = db_conn.execute(
        "SELECT symbol FROM ohlcv_1d WHERE date = %s ORDER BY symbol", (TRADING_DATE,)
    ).fetchall()
    assert rows == [(SYMBOL_A,)]


def test_non_trading_date_writes_nothing(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_future(SYMBOL_A)])
    _seed_calendar(db_conn)
    _insert_1m_bars(
        db_conn,
        [
            (
                SYMBOL_A,
                datetime.datetime(2030, 3, 10, 9, 0, tzinfo=VN_TZ),
                13000,
                13050,
                12990,
                13010,
                50,
            ),
        ],
    )

    report = build_futures_daily_bars(db_conn, trading_date=NON_TRADING_DATE)

    assert report == FuturesDailyReport(contracts=0, rows=0, without_bars=[])
    count = db_conn.execute(
        "SELECT count(*) FROM ohlcv_1d WHERE symbol = %s",
        (SYMBOL_A,),
    ).fetchone()
    assert count == (0,)


def test_eod_checks_stay_green_with_futures_rows(db_conn: psycopg.Connection) -> None:
    try:
        upsert_instruments(
            db_conn,
            [
                InstrumentInfo(SYMBOL_STOCK, "HOSE", "Stock", "stock", 0),
                _future(SYMBOL_A),
            ],
        )
        _seed_calendar(db_conn)
        upsert_daily_bars(
            db_conn,
            [DailyBar(SYMBOL_STOCK, TRADING_DATE, 45000, 46000, 44500, 45500, 1000, "test")],
        )
        _insert_1m_bars(
            db_conn,
            [
                (
                    SYMBOL_A,
                    datetime.datetime(2030, 3, 11, 8, 45, tzinfo=VN_TZ),
                    13000,
                    13100,
                    12950,
                    13050,
                    300,
                ),
            ],
        )

        report = build_futures_daily_bars(db_conn, trading_date=TRADING_DATE)
        assert report == FuturesDailyReport(contracts=1, rows=1, without_bars=[])
        compute_indicators(db_conn)

        assert check_ohlcv_quality(db_conn) == QualityCounts(
            ohlc_order=0, non_positive=0, negative_volume=0, bars_on_non_trading_days=0
        )
        assert indicator_row_gap(db_conn) == 0
        indicator_symbols = {
            row[0]
            for row in db_conn.execute(
                "SELECT symbol FROM indicators_daily WHERE date = %s", (TRADING_DATE,)
            ).fetchall()
        }
        assert indicator_symbols == {SYMBOL_STOCK, SYMBOL_A}
    finally:
        db_conn.rollback()
        db_conn.execute(
            "DELETE FROM indicators_daily WHERE symbol IN (%s, %s)", (SYMBOL_STOCK, SYMBOL_A)
        )
        db_conn.execute("DELETE FROM ohlcv_1d WHERE symbol IN (%s, %s)", (SYMBOL_STOCK, SYMBOL_A))
        db_conn.execute("DELETE FROM ohlcv_1m WHERE symbol = %s", (SYMBOL_A,))
        db_conn.execute(
            "DELETE FROM instruments WHERE symbol IN (%s, %s)", (SYMBOL_STOCK, SYMBOL_A)
        )
        db_conn.execute(
            "DELETE FROM trading_calendar WHERE date BETWEEN %s AND %s",
            (NON_TRADING_DATE, TRADING_DATE + datetime.timedelta(days=1)),
        )
        db_conn.commit()
