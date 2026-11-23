import datetime
from pathlib import Path

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, RangedFakeSource

from gemtrade_data.adapters.base import RawRecord
from gemtrade_data.config import Settings
from gemtrade_data.db.repo import replace_calendar, upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.jobs.entrypoints import (
    QualityCounts,
    check_ohlcv_quality,
    compute_indicators,
    indicator_row_gap,
    refresh_market,
)

pytestmark = pytest.mark.db

RUN_TIME = datetime.datetime(2026, 11, 24, 16, 0, tzinfo=datetime.UTC)
DETAIL_KEYS = {
    "symbols_ok",
    "symbols_failed",
    "symbols_empty",
    "adjusted",
    "raw_captured",
    "issues",
    "failures",
}
FIRST_DAY = datetime.date(2026, 1, 5)
BAR_COUNT = 30
PRICE = 100


def _instrument() -> InstrumentInfo:
    return InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)


def _bar(day: datetime.date, open_: int = PRICE, low: int = PRICE) -> DailyBar:
    return DailyBar("FPT", day, open_, PRICE, low, PRICE, 100, "fake")


def _settings(bronze_dir: Path) -> Settings:
    return Settings.from_env(
        {"DATABASE_URL": DEFAULT_TEST_DATABASE_URL, "BRONZE_URI": str(bronze_dir)}
    )


def _record(day: str) -> RawRecord:
    return {"date": day, "open": PRICE, "high": PRICE, "low": PRICE, "close": PRICE, "volume": 100}


def test_refresh_market_detail_keys(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    upsert_instruments(db_conn, [_instrument()])
    source = RangedFakeSource({"FPT": [_record("2026-11-20")]}, instruments=[_instrument()])

    outcome = refresh_market(
        db_conn, source, _settings(tmp_path), run_id="r1", now=lambda: RUN_TIME
    )

    assert outcome.status == "success"
    assert set(outcome.detail) == DETAIL_KEYS


def test_check_ohlcv_quality_counts_violations(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument()])
    holiday = FIRST_DAY + datetime.timedelta(days=1)
    replace_calendar(db_conn, FIRST_DAY, holiday, {FIRST_DAY}, "fake")
    upsert_daily_bars(db_conn, [_bar(FIRST_DAY, open_=PRICE - 1, low=PRICE), _bar(holiday)])

    counts = check_ohlcv_quality(db_conn)

    assert counts == QualityCounts(
        ohlc_order=1, non_positive=0, negative_volume=0, bars_on_non_trading_days=1
    )


def test_indicator_row_gap(db_conn: psycopg.Connection) -> None:
    upsert_instruments(db_conn, [_instrument()])
    days = [FIRST_DAY + datetime.timedelta(days=offset) for offset in range(BAR_COUNT)]
    upsert_daily_bars(db_conn, [_bar(day) for day in days])
    compute_indicators(db_conn)
    assert indicator_row_gap(db_conn) == 0

    db_conn.execute("DELETE FROM indicators_daily WHERE date = %s", (days[0],))

    assert indicator_row_gap(db_conn) == 1
