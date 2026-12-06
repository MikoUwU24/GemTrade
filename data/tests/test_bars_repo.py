import datetime

import psycopg
import pytest

from gemtrade_data.db.repo import upsert_instruments
from gemtrade_data.domain import InstrumentInfo
from gemtrade_data.realtime.bars_repo import Bar1mRow, upsert_bars_1m, upsert_latest_prices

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


def _run_refresh_policy(conn: psycopg.Connection, view: str) -> None:
    row = conn.execute(
        "SELECT j.job_id FROM timescaledb_information.jobs j"
        " JOIN timescaledb_information.continuous_aggregates c"
        " ON c.materialization_hypertable_name = j.hypertable_name"
        " WHERE j.proc_name = 'policy_refresh_continuous_aggregate' AND c.view_name = %s",
        (view,),
    ).fetchone()
    assert row is not None, f"no refresh policy on {view}"
    conn.execute("CALL run_job(%s)", (row[0],))


def test_refresh_policy_materializes_late_bars_days_old(db_conn: psycopg.Connection) -> None:
    """A replayed or backfilled bar written days after its bucket still reaches ohlcv_5m."""
    _seed(db_conn)
    now = datetime.datetime.now(datetime.UTC).replace(second=0, microsecond=0)
    recent = now - datetime.timedelta(minutes=10)
    upsert_bars_1m(db_conn, [Bar1mRow("FPT", recent, 100, 102, 98, 101, 10)])
    db_conn.commit()
    db_conn.autocommit = True
    # Materializing a recent bucket moves the watermark past the late bar, so real-time
    # aggregation no longer covers it: only a refresh can make it visible.
    _run_refresh_policy(db_conn, "ohlcv_5m")

    late_bucket = now - datetime.timedelta(days=3)
    late_bucket -= datetime.timedelta(minutes=late_bucket.minute % 5)
    try:
        upsert_bars_1m(db_conn, [Bar1mRow("FPT", late_bucket, 200, 205, 195, 204, 7)])
        _run_refresh_policy(db_conn, "ohlcv_5m")

        rows = db_conn.execute(
            "SELECT open, high, low, close, volume FROM ohlcv_5m WHERE ts = %s", (late_bucket,)
        ).fetchall()
        assert rows == [(200, 205, 195, 204, 7)]
    finally:
        _drop_recent_bars(db_conn, since=late_bucket - datetime.timedelta(hours=1))


def _drop_recent_bars(conn: psycopg.Connection, since: datetime.datetime) -> None:
    """Un-materialize this test's bars: inside the 30-day window the background policy also
    materializes them, and other suites (api test:db) read the aggregates without truncating."""
    conn.execute("DELETE FROM ohlcv_1m WHERE ts >= %s", (since,))
    until = datetime.datetime.now(datetime.UTC) + datetime.timedelta(hours=2)
    for view in ("ohlcv_5m", "ohlcv_15m", "ohlcv_1h"):
        conn.execute(f"CALL refresh_continuous_aggregate('{view}', %s, %s)", (since, until))


def test_upsert_latest_prices_keeps_newest_bar(db_conn: psycopg.Connection) -> None:
    _seed(db_conn)
    ts_0915 = datetime.datetime(2026, 1, 5, 2, 15, tzinfo=datetime.UTC)
    ts_0916 = datetime.datetime(2026, 1, 5, 2, 16, tzinfo=datetime.UTC)
    upsert_latest_prices(db_conn, [Bar1mRow("FPT", ts_0915, 100, 102, 99, 101, 10)])
    upsert_latest_prices(db_conn, [Bar1mRow("FPT", ts_0916, 101, 105, 100, 104, 20)])
    # Late tick revising 09:15 bar must not overwrite newer 09:16 price.
    upsert_latest_prices(db_conn, [Bar1mRow("FPT", ts_0915, 100, 103, 98, 999, 15)])

    row = db_conn.execute("SELECT close, ts FROM latest_prices WHERE symbol = 'FPT'").fetchone()
    assert row == (104, ts_0916)


def test_upsert_latest_prices_one_row_per_symbol(db_conn: psycopg.Connection) -> None:
    upsert_instruments(
        db_conn,
        [
            InstrumentInfo(symbol="FPT", exchange="HOSE", name="FPT", kind="stock", price_scale=0),
            InstrumentInfo(symbol="VCB", exchange="HOSE", name="VCB", kind="stock", price_scale=0),
        ],
    )
    ts_0915 = datetime.datetime(2026, 1, 5, 2, 15, tzinfo=datetime.UTC)
    ts_0916 = datetime.datetime(2026, 1, 5, 2, 16, tzinfo=datetime.UTC)
    batch = [
        Bar1mRow("FPT", ts_0916, 100, 102, 99, 102, 10),
        Bar1mRow("VCB", ts_0915, 80, 82, 79, 81, 5),
        Bar1mRow("FPT", ts_0915, 100, 101, 98, 99, 8),
    ]
    assert upsert_latest_prices(db_conn, batch) == 2

    rows = db_conn.execute("SELECT symbol, close, ts FROM latest_prices ORDER BY symbol").fetchall()
    assert rows == [("FPT", 102, ts_0916), ("VCB", 81, ts_0915)]
