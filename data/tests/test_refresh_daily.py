import datetime
import json
import os
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, RangedFakeSource

from gemtrade_data.adapters.base import RawRecord
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.cli import _summarize_refresh, main
from gemtrade_data.db.repo import upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.jobs.refresh_daily import RefreshReport, find_adjustment, refresh_daily

VN = ZoneInfo("Asia/Ho_Chi_Minh")
D1 = datetime.date(2026, 11, 18)
D2 = datetime.date(2026, 11, 19)
D3 = datetime.date(2026, 11, 20)
RUN_DATE = datetime.date(2026, 11, 24)
AFTER_CLOSE = datetime.datetime(2026, 11, 24, 16, 0, tzinfo=VN)
BEFORE_CLOSE = datetime.datetime(2026, 11, 24, 10, 0, tzinfo=VN)
HISTORY_START = datetime.date(2012, 1, 1)
STORED_DAYS = ("2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20")
BASE_CLOSE = 10000
ADJUSTMENT_RATIO = 0.9


def _bar(day: datetime.date, close: int) -> DailyBar:
    return DailyBar("FPT", day, close, close, close, close, 100, "fake")


def _record(day: str, close: int = BASE_CLOSE) -> RawRecord:
    return {"date": day, "open": close, "high": close, "low": close, "close": close, "volume": 100}


def _scaled(records: list[RawRecord]) -> list[RawRecord]:
    return [
        {
            **record,
            **{
                key: int(int(str(record[key])) * ADJUSTMENT_RATIO)
                for key in ("open", "high", "low", "close")
            },
        }
        for record in records
    ]


def test_refresh_summary_asks_for_indicator_recompute_when_adjusted() -> None:
    summary = _summarize_refresh(RefreshReport(symbols_ok=2, adjusted=["FPT", "VNM"]))

    assert "adjusted: FPT, VNM" in summary
    assert "FPT, VNM changed history; run gemtrade-data compute-indicators" in summary


def test_refresh_summary_silent_on_indicators_without_adjustments() -> None:
    assert "compute-indicators" not in _summarize_refresh(RefreshReport(symbols_ok=1))


def test_find_adjustment_none_when_equal() -> None:
    stored = {D1: 100, D2: 110}

    assert find_adjustment(stored, [_bar(D1, 100), _bar(D2, 110)], RUN_DATE) is None


def test_find_adjustment_detects_latest_changed_date() -> None:
    stored = {D1: 100, D2: 110, D3: 120}
    fetched = [_bar(D1, 90), _bar(D2, 99), _bar(D3, 120)]

    adjustment = find_adjustment(stored, fetched, RUN_DATE)

    assert adjustment is not None
    assert adjustment.ref_date == D2
    assert adjustment.old_close == 110
    assert adjustment.new_close == 99
    assert adjustment.factor == Decimal(99) / Decimal(110)


def test_find_adjustment_ignores_run_date_bar() -> None:
    stored = {D3: 120, RUN_DATE: 130}

    assert find_adjustment(stored, [_bar(D3, 120), _bar(RUN_DATE, 117)], RUN_DATE) is None


def test_find_adjustment_ignores_missing_dates() -> None:
    stored = {D1: 100, D2: 110, D3: 120}

    assert find_adjustment(stored, [_bar(D2, 110), _bar(D3, 120)], RUN_DATE) is None


def _seed_instrument(conn: psycopg.Connection) -> list[InstrumentInfo]:
    instruments = [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)]
    upsert_instruments(conn, instruments)
    conn.commit()
    return instruments


def _seed_stored_bars(conn: psycopg.Connection) -> None:
    _seed_instrument(conn)
    upsert_daily_bars(
        conn, [_bar(datetime.date.fromisoformat(day), BASE_CLOSE) for day in STORED_DAYS]
    )
    conn.commit()


def _refresh(
    conn: psycopg.Connection,
    source: RangedFakeSource,
    tmp_path: Path,
    now: datetime.datetime = AFTER_CLOSE,
) -> RefreshReport:
    instruments = _seed_instrument(conn)
    return refresh_daily(
        conn,
        source,
        BronzeWriter(f"file://{tmp_path}"),
        instruments,
        run_id="run1",
        now=lambda: now,
        sleep=lambda _seconds: None,
    )


def _count(conn: psycopg.Connection, table: str) -> int:
    row = conn.execute(f"SELECT count(*) FROM {table}").fetchone()
    assert row is not None
    return int(row[0])


@pytest.mark.db
def test_new_symbol_loads_full_history_without_event(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    source = RangedFakeSource({"FPT": [_record(day) for day in (*STORED_DAYS, "2026-11-24")]})

    report = _refresh(db_conn, source, tmp_path)

    assert source.fetch_calls[0] == ("FPT", HISTORY_START, RUN_DATE)
    assert len(source.fetch_calls) == 1
    assert _count(db_conn, "adjustment_events") == 0
    assert report.bars_written == 5
    assert report.adjusted == []


@pytest.mark.db
def test_unchanged_symbol_fetches_window_only(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    _seed_stored_bars(db_conn)
    source = RangedFakeSource({"FPT": [_record(day) for day in (*STORED_DAYS, "2026-11-24")]})

    report = _refresh(db_conn, source, tmp_path)

    assert source.fetch_calls == [("FPT", datetime.date(2026, 11, 10), RUN_DATE)]
    assert _count(db_conn, "adjustment_events") == 0
    assert report.symbols_ok == 1
    assert report.adjusted == []


@pytest.mark.db
def test_changed_history_triggers_event_and_full_refetch(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_stored_bars(db_conn)
    source = RangedFakeSource({})
    source.set_records(
        "FPT", [*_scaled([_record(day) for day in STORED_DAYS]), _record("2026-11-24")]
    )

    report = _refresh(db_conn, source, tmp_path)

    assert [call[1] for call in source.fetch_calls] == [datetime.date(2026, 11, 10), HISTORY_START]
    assert _count(db_conn, "adjustment_events") == 1
    closes = db_conn.execute(
        "SELECT close FROM ohlcv_1d WHERE symbol = 'FPT' AND date < %s", (RUN_DATE,)
    ).fetchall()
    assert {row[0] for row in closes} == {int(BASE_CLOSE * ADJUSTMENT_RATIO)}
    assert report.adjusted == ["FPT"]
    assert sorted(path.stem for path in tmp_path.rglob("*.parquet")) == [
        "run1-FPT",
        "run1-FPT-full",
    ]


@pytest.mark.db
def test_raw_capture_skipped_before_close(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    source = RangedFakeSource({"FPT": [_record(day) for day in (*STORED_DAYS, "2026-11-24")]})

    report = _refresh(db_conn, source, tmp_path, now=BEFORE_CLOSE)

    assert _count(db_conn, "ohlcv_1d_raw") == 0
    assert report.raw_captured == 0
    assert _count(db_conn, "ohlcv_1d") == 4


@pytest.mark.db
def test_run_before_close_skips_forming_bar(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    _seed_stored_bars(db_conn)
    source = RangedFakeSource({"FPT": [_record(day) for day in (*STORED_DAYS, "2026-11-24")]})

    _refresh(db_conn, source, tmp_path, now=BEFORE_CLOSE)

    assert source.fetch_calls == [("FPT", datetime.date(2026, 11, 10), datetime.date(2026, 11, 23))]
    stored_dates = db_conn.execute("SELECT date FROM ohlcv_1d WHERE symbol = 'FPT'").fetchall()
    assert RUN_DATE not in {row[0] for row in stored_dates}


@pytest.mark.db
def test_intraday_bar_does_not_trigger_event_next_day(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    _seed_stored_bars(db_conn)
    intraday = [_record(day) for day in (*STORED_DAYS, "2026-11-24")]
    _refresh(db_conn, RangedFakeSource({"FPT": intraday}), tmp_path, now=BEFORE_CLOSE)
    final = [
        *[_record(day) for day in STORED_DAYS],
        _record("2026-11-24", BASE_CLOSE + 500),
        _record("2026-11-25"),
    ]
    next_day = RangedFakeSource({"FPT": final})

    report = refresh_daily(
        db_conn,
        next_day,
        BronzeWriter(f"file://{tmp_path}"),
        [InstrumentInfo("FPT", "HOSE", "FPT Corp", "stock", 0)],
        run_id="run2",
        now=lambda: datetime.datetime(2026, 11, 25, 16, 0, tzinfo=VN),
        sleep=lambda _seconds: None,
    )

    assert _count(db_conn, "adjustment_events") == 0
    assert report.adjusted == []
    close = db_conn.execute(
        "SELECT close FROM ohlcv_1d WHERE symbol = 'FPT' AND date = %s", (RUN_DATE,)
    ).fetchone()
    assert close == (BASE_CLOSE + 500,)


@pytest.mark.db
def test_raw_capture_after_close(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    source = RangedFakeSource({"FPT": [_record(day) for day in (*STORED_DAYS, "2026-11-24")]})

    report = _refresh(db_conn, source, tmp_path, now=AFTER_CLOSE)

    rows = db_conn.execute("SELECT date FROM ohlcv_1d_raw").fetchall()
    assert [row[0] for row in rows] == [RUN_DATE]
    assert report.raw_captured == 1


@pytest.mark.db
def test_event_on_run_date_detected(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    _seed_stored_bars(db_conn)
    source = RangedFakeSource(
        {"FPT": [*_scaled([_record(day) for day in STORED_DAYS]), _record("2026-11-24", 9100)]}
    )

    _refresh(db_conn, source, tmp_path)

    row = db_conn.execute(
        "SELECT detected_on, ref_date, old_close, new_close FROM adjustment_events"
    ).fetchone()
    assert row == (RUN_DATE, D3, BASE_CLOSE, int(BASE_CLOSE * ADJUSTMENT_RATIO))


@pytest.mark.db
def test_cli_refresh_daily_records_job(
    db_conn: psycopg.Connection, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed_instrument(db_conn)
    source = RangedFakeSource({"FPT": [_record(day) for day in STORED_DAYS]})
    monkeypatch.setenv(
        "DATABASE_URL", os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    )
    monkeypatch.setenv("BRONZE_URI", f"file://{tmp_path}")
    monkeypatch.setenv("SOURCE_DELAY_SEC", "0")

    code = main(["refresh-daily", "--symbols", "FPT"], source_factory=lambda _settings: source)

    assert code == 0
    row = db_conn.execute(
        "SELECT job, status, detail FROM job_runs ORDER BY id DESC LIMIT 1"
    ).fetchone()
    assert row is not None
    assert (row[0], row[1]) == ("refresh_daily", "success")
    detail = row[2] if isinstance(row[2], dict) else json.loads(row[2])
    assert detail["adjusted"] == []
    assert detail["raw_captured"] == 0
    assert detail["symbols_failed"] == []


class EmptyFullHistorySource(RangedFakeSource):
    """Serves the refresh window but returns nothing for a full-history refetch."""

    def fetch_daily(self, symbol: str, start: datetime.date, end: datetime.date) -> list[RawRecord]:
        records = super().fetch_daily(symbol, start, end)
        return [] if start == HISTORY_START else records


@pytest.mark.db
def test_empty_full_refetch_rolls_back_event(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    _seed_stored_bars(db_conn)
    source = EmptyFullHistorySource(
        {"FPT": [*_scaled([_record(day) for day in STORED_DAYS]), _record("2026-11-24")]}
    )

    report = _refresh(db_conn, source, tmp_path)

    assert [call[1] for call in source.fetch_calls] == [datetime.date(2026, 11, 10), HISTORY_START]
    assert _count(db_conn, "adjustment_events") == 0
    closes = db_conn.execute("SELECT DISTINCT close FROM ohlcv_1d WHERE symbol = 'FPT'").fetchall()
    assert closes == [(BASE_CLOSE,)]
    assert report.symbols_failed == ["FPT"]
    assert "FullRefetchError" in report.failures["FPT"]
