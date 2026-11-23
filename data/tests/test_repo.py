import datetime
from decimal import Decimal

import psycopg
import pytest

from gemtrade_data.db.repo import (
    insert_adjustment_event,
    insert_raw_bars,
    last_bar_dates,
    list_instruments,
    load_closes,
    load_trading_days,
    replace_calendar,
    upsert_daily_bars,
    upsert_instruments,
)
from gemtrade_data.domain import AdjustmentEvent, DailyBar, InstrumentInfo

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


def test_upsert_rejects_duplicate_keys_and_writes_nothing(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("AAA")])
    with pytest.raises(ValueError, match=r"AAA.*2026-01-05"):
        upsert_daily_bars(db_conn, [_bar("AAA", 0, close=1), _bar("AAA", 0, close=2)])
    assert _count_bars(db_conn) == 0


def _compress_old_chunks(conn: psycopg.Connection) -> int:
    rows = conn.execute(
        "SELECT compress_chunk(c) FROM show_chunks('ohlcv_1d', older_than => DATE '2021-01-01') c"
    ).fetchall()
    return len(rows)


@pytest.mark.parametrize("batch_size", [1, 1200], ids=["executemany", "copy_merge"])
def test_upsert_into_compressed_chunk(db_conn: psycopg.Connection, batch_size: int) -> None:
    old_day = datetime.date(2020, 3, 5)
    upsert_instruments(db_conn, [_instrument("AAA")])

    def bar(offset: int, close: int) -> DailyBar:
        return DailyBar("AAA", old_day + datetime.timedelta(days=offset), 1, 2, 1, close, 10, "t")

    upsert_daily_bars(db_conn, [bar(offset, 100) for offset in range(batch_size)])
    assert _compress_old_chunks(db_conn) >= 1
    upsert_daily_bars(db_conn, [bar(offset, 777) for offset in range(batch_size)])
    row = db_conn.execute(
        "SELECT count(*), min(close), max(close) FROM ohlcv_1d WHERE symbol = 'AAA'"
    ).fetchone()
    assert row == (batch_size, 777, 777)


def test_insert_raw_bars_keeps_first_seen(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("FPT")])
    day = datetime.date(2026, 11, 24)

    def bar(close: int) -> DailyBar:
        return DailyBar("FPT", day, close, close, close, close, 1000, "test")

    assert insert_raw_bars(db_conn, [bar(45000)]) == 1
    assert insert_raw_bars(db_conn, [bar(46000)]) == 0
    row = db_conn.execute("SELECT close FROM ohlcv_1d_raw WHERE symbol = 'FPT'").fetchone()
    assert row == (45000,)


def test_insert_adjustment_event_is_idempotent(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("FPT")])
    event = AdjustmentEvent(
        symbol="FPT",
        detected_on=datetime.date(2026, 11, 24),
        ref_date=datetime.date(2026, 11, 23),
        old_close=50000,
        new_close=45000,
        factor=Decimal("0.9"),
        source="test",
    )
    assert insert_adjustment_event(db_conn, event) is True
    assert insert_adjustment_event(db_conn, event) is False


def test_load_closes_window(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument("AAA")])
    upsert_daily_bars(db_conn, [_bar("AAA", offset, close=100 + offset) for offset in range(5)])
    closes = load_closes(
        db_conn, "AAA", DAY + datetime.timedelta(days=1), DAY + datetime.timedelta(days=3)
    )
    assert closes == {DAY + datetime.timedelta(days=offset): 100 + offset for offset in (1, 2, 3)}
