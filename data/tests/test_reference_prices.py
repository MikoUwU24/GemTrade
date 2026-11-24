import datetime

import psycopg
import pytest

from gemtrade_data.db.repo import upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.realtime.quote_book import NO_LIMITS, PriceLimits
from gemtrade_data.realtime.reference_prices import load_instruments, load_price_limits

pytestmark = pytest.mark.db

TODAY = datetime.date(2026, 11, 25)
YESTERDAY = TODAY - datetime.timedelta(days=1)


def _seed(conn: psycopg.Connection) -> None:
    upsert_instruments(
        conn,
        [
            InstrumentInfo("FPT", "HOSE", "FPT", "stock", 0),
            InstrumentInfo("CVPB2630", "HOSE", "CW VPB", "cw", 0),
            InstrumentInfo("41I1GC000", "HNX", "VN30F1M", "future", 1),
        ],
    )
    upsert_daily_bars(conn, [DailyBar("FPT", YESTERDAY, 1, 1, 1, 46850, 10, "test")])
    conn.execute(
        "INSERT INTO reference_prices (symbol, trading_date, ref, ceil, floor, source) VALUES "
        "('CVPB2630', %s, 340, 920, 10, 'test'), ('41I1GC000', %s, 17893, 19145, 16641, 'test'),"
        " ('FPT', %s, 1, 1, 1, 'test')",
        (TODAY, TODAY, YESTERDAY),
    )
    conn.commit()


def test_reference_prices_rows_win_for_the_trading_date(db_conn: psycopg.Connection) -> None:
    _seed(db_conn)
    limits = load_price_limits(db_conn, load_instruments(db_conn), TODAY)
    assert limits["CVPB2630"] == PriceLimits(ref=340, ceil=920, floor=10)
    assert limits["41I1GC000"] == PriceLimits(ref=17893, ceil=19145, floor=16641)


def test_without_a_row_the_last_close_and_flat_band_are_the_fallback(
    db_conn: psycopg.Connection,
) -> None:
    _seed(db_conn)
    limits = load_price_limits(db_conn, load_instruments(db_conn), TODAY)
    # FPT's row is for yesterday only: today falls back to the close with HOSE's 7%.
    assert limits["FPT"] == PriceLimits(ref=46850, ceil=50129, floor=43571)


def test_no_row_and_no_daily_bar_means_no_limits(db_conn: psycopg.Connection) -> None:
    _seed(db_conn)
    limits = load_price_limits(db_conn, load_instruments(db_conn), TODAY + datetime.timedelta(1))
    assert limits["CVPB2630"] == NO_LIMITS
