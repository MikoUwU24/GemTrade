import datetime
import os
from pathlib import Path

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, FakeSource

from gemtrade_data.adapters.base import SourceSymbolError
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.cli import main
from gemtrade_data.db.repo import replace_calendar, upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.jobs.ingest_daily import IngestReport, ingest_daily

pytestmark = pytest.mark.db

START = datetime.date(2024, 3, 4)
END = datetime.date(2024, 3, 8)
RUN_DATE = datetime.date(2024, 3, 9)
DELAY = 0.5


def _instrument(symbol: str) -> InstrumentInfo:
    return InstrumentInfo(symbol, "HOSE", f"{symbol} Corp", "stock", 0)


def _record(day: str, low: int = 9, high: int = 12) -> dict[str, object]:
    return {"date": day, "open": 10, "high": high, "low": low, "close": 11, "volume": 100}


def _records(*days: str) -> list[dict[str, object]]:
    return [_record(day) for day in days]


def _count(conn: psycopg.Connection) -> int:
    row = conn.execute("SELECT count(*) FROM ohlcv_1d").fetchone()
    assert row is not None
    return int(row[0])


def _seed(conn: psycopg.Connection, *symbols: str) -> list[InstrumentInfo]:
    instruments = [_instrument(symbol) for symbol in symbols]
    upsert_instruments(conn, instruments)
    conn.commit()
    return instruments


def _run(
    conn: psycopg.Connection,
    source: FakeSource,
    tmp_path: Path,
    instruments: list[InstrumentInfo],
    *,
    run_id: str = "run1",
    sleeps: list[float] | None = None,
    incremental: bool = False,
) -> IngestReport:
    recorded = sleeps if sleeps is not None else []
    return ingest_daily(
        conn,
        source,
        BronzeWriter(f"file://{tmp_path}"),
        instruments,
        START,
        END,
        run_id=run_id,
        incremental=incremental,
        delay_sec=DELAY,
        sleep=recorded.append,
        today=lambda: RUN_DATE,
    )


def _parquet_files(tmp_path: Path) -> list[Path]:
    return sorted(tmp_path.rglob("*.parquet"))


def test_ingests_and_writes_bronze(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT", "VNM")
    source = FakeSource(
        {"FPT": _records("2024-03-04", "2024-03-05"), "VNM": _records("2024-03-04")}
    )

    report = _run(db_conn, source, tmp_path, instruments)

    assert report.bars_written == 3
    assert report.symbols_ok == 2
    assert _count(db_conn) == 3
    assert len(_parquet_files(tmp_path)) == 2
    assert all("dt=2024-03-09" in str(path) for path in _parquet_files(tmp_path))


def test_rerun_is_idempotent(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT", "VNM")
    source = FakeSource({"FPT": _records("2024-03-04"), "VNM": _records("2024-03-04")})

    _run(db_conn, source, tmp_path, instruments, run_id="run1")
    _run(db_conn, source, tmp_path, instruments, run_id="run2")

    assert _count(db_conn) == 2
    assert len(_parquet_files(tmp_path)) == 4


def test_error_bars_excluded(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT")
    source = FakeSource({"FPT": [_record("2024-03-04"), _record("2024-03-05", low=11, high=9)]})

    report = _run(db_conn, source, tmp_path, instruments)

    rows = db_conn.execute("SELECT date FROM ohlcv_1d ORDER BY date").fetchall()
    assert [row[0] for row in rows] == [START]
    assert [issue.rule for issue in report.issues] == ["ohlc_order"]


def test_gap_warning_keeps_bars(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT")
    replace_calendar(
        db_conn,
        START,
        END,
        {START, START + datetime.timedelta(days=1), START + datetime.timedelta(days=2)},
        "test",
    )
    db_conn.commit()
    source = FakeSource({"FPT": _records("2024-03-04", "2024-03-06")})

    report = _run(db_conn, source, tmp_path, instruments)

    assert _count(db_conn) == 2
    assert [issue.rule for issue in report.issues] == ["gap"]


def test_empty_symbol_skipped(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT", "VNM")
    source = FakeSource({"VNM": _records("2024-03-04")})

    report = _run(db_conn, source, tmp_path, instruments)

    assert report.symbols_empty == ["FPT"]
    assert report.symbols_ok == 1
    assert _count(db_conn) == 1


def test_retry_then_success(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT")
    source = FakeSource({"FPT": _records("2024-03-04")}, fail_times={"FPT": 2})
    sleeps: list[float] = []

    report = _run(db_conn, source, tmp_path, instruments, sleeps=sleeps)

    assert report.symbols_failed == []
    assert report.bars_written == 1
    assert sleeps == [DELAY * 1, DELAY * 2]


def test_retry_exhausted_marks_failed_and_continues(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    instruments = _seed(db_conn, "FPT", "VNM")
    source = FakeSource(
        {"FPT": _records("2024-03-04"), "VNM": _records("2024-03-04")}, fail_times={"FPT": 5}
    )

    report = _run(db_conn, source, tmp_path, instruments)

    assert report.symbols_failed == ["FPT"]
    assert report.symbols_ok == 1
    assert _count(db_conn) == 1


def test_incremental_starts_after_last_bar(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT", "VNM")
    upsert_daily_bars(
        db_conn, [DailyBar("FPT", datetime.date(2024, 3, 5), 10, 12, 9, 11, 100, "test")]
    )
    db_conn.commit()
    source = FakeSource({"FPT": _records("2024-03-06"), "VNM": _records("2024-03-04")})

    _run(db_conn, source, tmp_path, instruments, incremental=True)

    assert ("FPT", datetime.date(2024, 3, 6), END) in source.fetch_calls
    assert ("VNM", START, END) in source.fetch_calls


def test_incremental_skips_up_to_date_symbol(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT")
    upsert_daily_bars(db_conn, [DailyBar("FPT", END, 10, 12, 9, 11, 100, "test")])
    db_conn.commit()
    source = FakeSource({"FPT": _records("2024-03-08")})

    report = _run(db_conn, source, tmp_path, instruments, incremental=True)

    assert source.fetch_calls == []
    assert report.symbols_ok == 0


def test_cli_exit_code_partial(
    db_conn: psycopg.Connection, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed(db_conn, "FPT", "VNM")
    source = FakeSource(
        {"FPT": _records("2024-03-04"), "VNM": _records("2024-03-04")}, fail_times={"FPT": 99}
    )
    monkeypatch.setenv(
        "DATABASE_URL", os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    )
    monkeypatch.setenv("BRONZE_URI", f"file://{tmp_path}")
    monkeypatch.setenv("SOURCE_DELAY_SEC", "0")

    code = main(
        ["ingest-daily", "--start", "2024-03-04", "--end", "2024-03-08", "--symbols", "FPT,VNM"],
        source_factory=lambda _settings: source,
    )

    assert code == 2
    row = db_conn.execute("SELECT status FROM job_runs ORDER BY id DESC LIMIT 1").fetchone()
    assert row is not None
    assert row[0] == "partial"


def test_unexpected_symbol_error_is_isolated(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT", "VNM")
    source = FakeSource(
        {"FPT": _records("2024-03-04"), "VNM": _records("2024-03-04")}, parse_fails={"FPT"}
    )

    report = _run(db_conn, source, tmp_path, instruments)

    assert report.symbols_failed == ["FPT"]
    assert "malformed record" in report.failures["FPT"]
    assert report.symbols_ok == 1
    assert _count(db_conn) == 1


def test_unexpected_fetch_error_is_isolated(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT", "VNM")
    source = FakeSource(
        {"FPT": _records("2024-03-04"), "VNM": _records("2024-03-04")},
        fetch_errors={"FPT": ValueError("DNSE OHLC for FPT has no 't' array")},
    )

    report = _run(db_conn, source, tmp_path, instruments)

    assert report.symbols_failed == ["FPT"]
    assert "no 't' array" in report.failures["FPT"]
    assert report.symbols_ok == 1
    assert _count(db_conn) == 1


def test_unknown_symbol_error_is_isolated(db_conn: psycopg.Connection, tmp_path: Path) -> None:
    instruments = _seed(db_conn, "FPT", "VNM")
    source = FakeSource(
        {"FPT": _records("2024-03-04"), "VNM": _records("2024-03-04")},
        fetch_errors={"FPT": SourceSymbolError("DNSE does not know symbol FPT")},
    )

    report = _run(db_conn, source, tmp_path, instruments)

    assert report.symbols_failed == ["FPT"]
    assert report.symbols_ok == 1


def test_cli_exit_code_partial_on_unexpected_error(
    db_conn: psycopg.Connection, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed(db_conn, "FPT", "VNM")
    source = FakeSource(
        {"FPT": _records("2024-03-04"), "VNM": _records("2024-03-04")}, parse_fails={"FPT"}
    )
    monkeypatch.setenv(
        "DATABASE_URL", os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    )
    monkeypatch.setenv("BRONZE_URI", f"file://{tmp_path}")
    monkeypatch.setenv("SOURCE_DELAY_SEC", "0")

    code = main(
        ["ingest-daily", "--start", "2024-03-04", "--end", "2024-03-08", "--symbols", "FPT,VNM"],
        source_factory=lambda _settings: source,
    )

    assert code == 2


def _cli_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv(
        "DATABASE_URL", os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    )
    monkeypatch.setenv("BRONZE_URI", f"file://{tmp_path}")
    monkeypatch.setenv("SOURCE_DELAY_SEC", "0")


def _last_job_status(conn: psycopg.Connection) -> str:
    row = conn.execute("SELECT status FROM job_runs ORDER BY id DESC LIMIT 1").fetchone()
    assert row is not None
    return str(row[0])


def test_cli_exit_code_failed_when_every_symbol_fails(
    db_conn: psycopg.Connection, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed(db_conn, "FPT", "VNM")
    source = FakeSource({}, fail_times={"FPT": 99, "VNM": 99})
    _cli_env(monkeypatch, tmp_path)

    code = main(
        ["ingest-daily", "--start", "2024-03-04", "--end", "2024-03-08"],
        source_factory=lambda _settings: source,
    )

    assert code == 1
    assert _last_job_status(db_conn) == "failed"


def test_cli_fails_when_no_instruments_seeded(
    db_conn: psycopg.Connection,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _cli_env(monkeypatch, tmp_path)
    db_conn.commit()  # release the fixture's TRUNCATE locks before the CLI opens its own connection

    code = main(
        ["ingest-daily", "--start", "2024-03-04", "--end", "2024-03-08"],
        source_factory=lambda _settings: FakeSource({}),
    )

    assert code == 1
    assert "seed-instruments" in capsys.readouterr().err
    assert _last_job_status(db_conn) == "failed"
