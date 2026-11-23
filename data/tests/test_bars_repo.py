import datetime

import psycopg
import pytest

from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.realtime.bars_repo import Bar1mRow, upsert_bars_1m

pytestmark = pytest.mark.db

T0 = datetime.datetime(2026, 1, 5, 2, 0, tzinfo=datetime.UTC)


def _seed(conn: psycopg.Connection) -> None:
    upsert_instruments(
        conn,
        [InstrumentInfo(symbol="FPT", exchange="HOSE", name="FPT", kind="stock", price_scale=0)],
    )


def _bar(minute: int, volume: int = 10, price: int = 100) -> Bar1mRow:
    return Bar1mRow(
        "FPT",
        T0 + datetime.timedelta(minutes=minute),
        price,
        price + 2,
        price - 2,
        price + 1,
        volume,
    )


def test_upsert_overwrites_existing_bar(db_conn: psycopg.Connection) -> None:
    _seed(db_conn)
    assert upsert_bars_1m(db_conn, [_bar(0), _bar(1)]) == 2
    upsert_bars_1m(db_conn, [_bar(0, volume=99)])
    rows = db_conn.execute("SELECT volume FROM ohlcv_1m ORDER BY ts").fetchall()
    assert rows == [(99,), (10,)]


def test_empty_batch_is_noop(db_conn: psycopg.Connection) -> None:
    assert upsert_bars_1m(db_conn, []) == 0


def test_15m_aggregate_rolls_up_bars(db_conn: psycopg.Connection) -> None:
    _seed(db_conn)
    bars = [_bar(i, volume=i + 1, price=100 + i) for i in range(15)]
    upsert_bars_1m(db_conn, bars)
    db_conn.commit()
    db_conn.autocommit = True
    db_conn.execute(
        "CALL refresh_continuous_aggregate('ohlcv_15m', %s, %s)",
        (T0, T0 + datetime.timedelta(minutes=30)),
    )
    rows = db_conn.execute("SELECT open, high, low, close, volume FROM ohlcv_15m").fetchall()
    assert rows == [(100, 116, 98, 115, sum(range(1, 16)))]


def test_high_below_low_rejected(db_conn: psycopg.Connection) -> None:
    _seed(db_conn)
    bad = Bar1mRow("FPT", T0, 100, 90, 95, 100, 1)
    with pytest.raises(psycopg.errors.CheckViolation):
        upsert_bars_1m(db_conn, [bad])
