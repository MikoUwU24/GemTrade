import datetime
import math
from collections.abc import Sequence

import psycopg
import pytest

from gemtrade_data.db.job_runs import run_job
from gemtrade_data.db.repo import (
    BULK_MERGE_THRESHOLD,
    INDICATOR_COLUMNS,
    load_daily_series,
    upsert_daily_bars,
    upsert_indicators_daily,
    upsert_instruments,
)
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.indicators.compute import OhlcvSeries, warmup_bars
from gemtrade_data.jobs.indicators_daily import (
    COLUMN_SPECS,
    ColumnSpec,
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


FIRST_VALUE_INDEX = {
    "sma20": 19,
    "sma50": 49,
    "sma200": 199,
    "ema12": 35,
    "ema26": 77,
    "rsi14": 41,
    "macd": 86,
    "macd_signal": 86,
    "macd_hist": 86,
    "bb_upper": 19,
    "bb_middle": 19,
    "bb_lower": 19,
    "stoch_k": 17,
    "stoch_d": 17,
    "atr14": 41,
    "volume_ma20": 19,
}


@pytest.mark.parametrize(
    "position_and_spec", list(enumerate(COLUMN_SPECS)), ids=lambda p: p[1].column
)
def test_first_value_index_per_column(position_and_spec: tuple[int, ColumnSpec]) -> None:
    position, spec = position_and_spec
    rows = indicator_rows("AAA", _dates(BAR_COUNT), _ramp(BAR_COUNT))

    column = _column(rows, 2 + position)

    first = next(index for index, value in enumerate(column) if value is not None)
    assert first == FIRST_VALUE_INDEX[spec.column]
    assert first == warmup_bars(spec.indicator_id, spec.params) - 1


def test_flat_prices_yield_finite_values() -> None:
    count = 250
    flat = OhlcvSeries(
        close=[50.0] * count, high=[50.0] * count, low=[50.0] * count, volume=[7.0] * count
    )

    rows = indicator_rows("AAA", _dates(count), flat)

    values = {
        spec.column: [row[2 + position] for row in rows]
        for position, spec in enumerate(COLUMN_SPECS)
    }
    for column, column_values in values.items():
        assert all(
            v is None or (isinstance(v, float) and math.isfinite(v)) for v in column_values
        ), column
    assert values["stoch_k"][-1] == 50.0
    assert values["rsi14"][-1] == 50.0
    assert values["bb_upper"][-1] == values["bb_lower"][-1] == values["bb_middle"][-1] == 50.0


@pytest.mark.db
def test_bulk_upsert_uses_copy_path(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [InstrumentInfo("AAA", "HOSE", None, "stock", 0)])
    count = BULK_MERGE_THRESHOLD + 50
    column_count = len(INDICATOR_COLUMNS)
    stoch_d_offset = INDICATOR_COLUMNS.index("stoch_d")
    volume_ma_offset = INDICATOR_COLUMNS.index("volume_ma20")

    def build_rows(shift: float) -> list[tuple[str, datetime.date, *tuple[float | None, ...]]]:
        built: list[tuple[str, datetime.date, *tuple[float | None, ...]]] = []
        for index, day in enumerate(_dates(count)):
            cells: list[float | None] = [
                float(index * column_count + k) + shift for k in range(column_count)
            ]
            cells[0] = None
            built.append(("AAA", day, *cells))
        return built

    for shift in (0.0, 0.5):
        assert upsert_indicators_daily(db_conn, build_rows(shift)) == count

    stored = db_conn.execute(
        "SELECT count(*), max(stoch_d) FILTER (WHERE date = %s),"
        " max(volume_ma20) FILTER (WHERE date = %s), count(sma20) FROM indicators_daily",
        (_dates(count)[7], _dates(count)[7]),
    ).fetchone()
    assert stored == (
        count,
        7 * column_count + stoch_d_offset + 0.5,
        7 * column_count + volume_ma_offset + 0.5,
        0,
    )
