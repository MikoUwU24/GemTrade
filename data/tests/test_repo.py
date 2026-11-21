import datetime

import psycopg
import pytest

from gemtrade_data.db.repo import (
    last_bar_dates,
    list_instruments,
    load_trading_days,
    replace_calendar,
    upsert_daily_bars,
    upsert_instruments,
)
from gemtrade_data.domain import DailyBar, InstrumentInfo

pytestmark = pytest.mark.db

DAY = datetime.date(2026, 1, 5)


def _instrument(symbol: str, exchange: str = "HOSE") -> InstrumentInfo:
    return InstrumentInfo(
        symbol=symbol,
        exchange=exchange,  # type: ignore[arg-type]
        name=f"{symbol} Corp",
        kind="stock",
        price_scale=0,
    )


def _bar(symbol: str, offset: int, close: int = 100) -> DailyBar:
    return DailyBar(
        symbol=symbol,
        date=DAY + datetime.timedelta(days=offset),
        open=99,
        high=101,
        low=98,
        close=close,
        volume=1000,
        source="test",
    )


def _count_bars(conn: psycopg.Connection) -> int:
    row = conn.execute("SELECT count(*) FROM ohlcv_1d").fetchone()
    assert row is not None
    return int(row[0])


def test_upsert_daily_bars_idempotent(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("AAA")])
    bars = [_bar("AAA", offset) for offset in range(3)]
    upsert_daily_bars(db_conn, bars)
    upsert_daily_bars(db_conn, bars)
    assert _count_bars(db_conn) == 3


def test_upsert_updates_existing(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("AAA")])
    upsert_daily_bars(db_conn, [_bar("AAA", 0, close=100)])
    upsert_daily_bars(db_conn, [_bar("AAA", 0, close=123)])
    row = db_conn.execute("SELECT close FROM ohlcv_1d").fetchone()
    assert row is not None
    assert row[0] == 123


def test_upsert_large_batch_uses_merge_path(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("AAA")])
    bars = [_bar("AAA", offset) for offset in range(1200)]
    assert upsert_daily_bars(db_conn, bars) == 1200
    upsert_daily_bars(db_conn, [_bar("AAA", 0, close=555)])
    assert upsert_daily_bars(db_conn, bars) == 1200
    assert _count_bars(db_conn) == 1200


def test_upsert_requires_symbol(db_conn: psycopg.Connection) -> None:
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        upsert_daily_bars(db_conn, [_bar("ZZZ", 0)])


def test_upsert_instruments_refreshes_updated_at_and_fields(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("AAA")])
    # now() is frozen per transaction, so age the row to make a refresh observable.
    db_conn.execute("UPDATE instruments SET updated_at = '2020-01-01'")
    renamed = InstrumentInfo("AAA", "HNX", "New", "stock", 0)
    assert upsert_instruments(db_conn, [renamed]) == 1
    row = db_conn.execute("SELECT exchange, name, updated_at FROM instruments").fetchone()
    assert row is not None
    assert (row[0], row[1]) == ("HNX", "New")
    assert row[2].year > 2020


def test_last_bar_dates(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("AAA"), _instrument("BBB")])
    upsert_daily_bars(db_conn, [_bar("AAA", 0), _bar("AAA", 2), _bar("BBB", 1)])
    assert last_bar_dates(db_conn) == {
        "AAA": DAY + datetime.timedelta(days=2),
        "BBB": DAY + datetime.timedelta(days=1),
    }


def test_replace_calendar_and_load(db_conn: psycopg.Connection) -> None:
    start = datetime.date(2026, 1, 5)
    end = datetime.date(2026, 1, 11)
    trading = {start + datetime.timedelta(days=offset) for offset in range(5)}
    assert replace_calendar(db_conn, start, end, trading, "test") == 7
    assert load_trading_days(db_conn, start, end) == trading
    assert replace_calendar(db_conn, start, end, trading, "test") == 7


def test_list_instruments_filter_exchange(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("AAA", "HOSE"), _instrument("BBB", "HNX")])
    assert [i.symbol for i in list_instruments(db_conn)] == ["AAA", "BBB"]
    assert [i.symbol for i in list_instruments(db_conn, {"HNX"})] == ["BBB"]
    assert list_instruments(db_conn, set()) == []
