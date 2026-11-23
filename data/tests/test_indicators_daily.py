import datetime
from collections.abc import Sequence

import psycopg
import pytest

from gemtrade_data.db.job_runs import run_job
from gemtrade_data.db.repo import load_daily_series, upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.indicators.compute import OhlcvSeries
from gemtrade_data.jobs.indicators_daily import (
    COLUMN_SPECS,
    compute_indicators_daily,
    indicator_rows,
    to_outcome,
)

START = datetime.date(2024, 1, 1)
SMA200_INDEX = 2
EMA12_INDEX = 5
BAR_COUNT = 250


def _dates(count: int) -> list[datetime.date]:
    return [START + datetime.timedelta(days=offset) for offset in range(count)]


def _ramp(count: int) -> OhlcvSeries:
    close = [100.0 + index for index in range(count)]
    return OhlcvSeries(
        close=close,
        high=[value + 1 for value in close],
        low=[value - 1 for value in close],
        volume=[1000.0 + index for index in range(count)],
    )


def _column(rows: Sequence[tuple[object, ...]], position: int) -> list[object]:
    return [row[position] for row in rows]


def test_rows_mask_warmup() -> None:
    count = 60
    rows = indicator_rows("AAA", _dates(count), _ramp(count))

    sma20 = _column(rows, 2)
    assert sma20[:19] == [None] * 19
    assert sma20[19] is not None
    ema12 = _column(rows, 2 + 3)
    assert ema12[:35] == [None] * 35
    assert ema12[35] is not None
    assert _column(rows, 2 + 2) == [None] * count
    assert len(rows) == count
    assert all(len(row) == 2 + len(COLUMN_SPECS) for row in rows)


def test_scale_is_applied() -> None:
    count = 30
    price_scale_divisor = 100
    series = OhlcvSeries(
        close=[168879 / price_scale_divisor] * count,
        high=[168879 / price_scale_divisor] * count,
        low=[168879 / price_scale_divisor] * count,
        volume=[1.0] * count,
    )

    rows = indicator_rows("VNINDEX", _dates(count), series)

    assert _column(rows, 2)[19] == pytest.approx(1688.79)


def _seed(conn: psycopg.Connection, symbol: str, price_scale: int, count: int) -> None:
    upsert_instruments(conn, [InstrumentInfo(symbol, "HOSE", None, "stock", price_scale)])
    bars = [
        DailyBar(symbol, day, 1000 + i, 1010 + i, 990 + i, 1000 + i, 500 + i, "test")
        for i, day in enumerate(_dates(count))
    ]
    upsert_daily_bars(conn, bars)
    conn.commit()


@pytest.mark.db
def test_load_daily_series_divides_by_scale(db_conn: psycopg.Connection) -> None:
    _seed(db_conn, "VNINDEX", 2, 3)

    price_scale, series, dates = load_daily_series(db_conn, "VNINDEX")

    assert price_scale == 2
    assert series.close == [10.0, 10.01, 10.02]
    assert series.volume == [500.0, 501.0, 502.0]
    assert dates == _dates(3)


@pytest.mark.db
def test_compute_indicators_roundtrip(db_conn: psycopg.Connection) -> None:
    _seed(db_conn, "AAA", 0, BAR_COUNT)

    for _ in range(2):
        run_job(
            db_conn,
            "compute_indicators",
            "all",
            lambda: to_outcome(compute_indicators_daily(db_conn, None)),
        )

    count = db_conn.execute("SELECT count(*) FROM indicators_daily").fetchone()
    runs = db_conn.execute(
        "SELECT count(*) FROM job_runs WHERE job = 'compute_indicators' AND status = 'success'"
    ).fetchone()
    assert count == (BAR_COUNT,)
    assert runs == (2,)
    sma200_nulls = db_conn.execute(
        "SELECT count(*) FROM indicators_daily WHERE sma200 IS NULL"
    ).fetchone()
    assert sma200_nulls == (199,)
