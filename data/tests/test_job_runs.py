import psycopg
import pytest

from gemtrade_data.db.job_runs import JobOutcome, run_job
from gemtrade_data.db.repo import list_instruments, upsert_instruments
from gemtrade_data.domain import InstrumentInfo

pytestmark = pytest.mark.db


def _fetch_runs(conn: psycopg.Connection) -> list[tuple[object, ...]]:
    return conn.execute(
        "SELECT job, partition, status, rows, detail, error, finished_at FROM job_runs"
    ).fetchall()


def test_success_recorded(db_conn: psycopg.Connection) -> None:
    outcome = run_job(db_conn, "ingest", "2026-01-05", lambda: JobOutcome(3, "success", {}))

    assert outcome == JobOutcome(3, "success", {})
    ((job, partition, status, rows, detail, error, finished_at),) = _fetch_runs(db_conn)
    assert (job, partition, status, rows, detail, error) == (
        "ingest",
        "2026-01-05",
        "success",
        3,
        {},
        None,
    )
    assert finished_at is not None


def test_partial_recorded_with_detail(db_conn: psycopg.Connection) -> None:
    detail: dict[str, object] = {"failed_symbols": ["AAA"], "count": 1}

    run_job(db_conn, "ingest", "p", lambda: JobOutcome(2, "partial", detail))

    ((_, _, status, rows, stored_detail, _, _),) = _fetch_runs(db_conn)
    assert (status, rows, stored_detail) == ("partial", 2, detail)


def test_running_row_is_committed_before_fn_runs(db_conn: psycopg.Connection) -> None:
    seen: list[str] = []

    def fn() -> JobOutcome:
        with psycopg.connect(db_conn.info.dsn, password=db_conn.info.password) as other:
            row = other.execute("SELECT status FROM job_runs").fetchone()
            seen.append(row[0] if row else "missing")
        return JobOutcome(0, "success", {})

    run_job(db_conn, "ingest", "p", fn)

    assert seen == ["running"]


def test_failure_recorded_and_reraised(db_conn: psycopg.Connection) -> None:
    def fn() -> JobOutcome:
        raise ValueError("boom")

    with pytest.raises(ValueError, match="boom"):
        run_job(db_conn, "ingest", "p", fn)

    ((_, _, status, _, _, error, finished_at),) = _fetch_runs(db_conn)
    assert status == "failed"
    assert isinstance(error, str)
    assert "boom" in error
    assert finished_at is not None


def test_failure_rolls_back_fn_writes(db_conn: psycopg.Connection) -> None:
    def fn() -> JobOutcome:
        upsert_instruments(
            db_conn,
            [InstrumentInfo(symbol="AAA", exchange="HOSE", name=None, kind="stock", price_scale=0)],
        )
        raise RuntimeError("after write")

    with pytest.raises(RuntimeError):
        run_job(db_conn, "ingest", "p", fn)

    assert list_instruments(db_conn) == []
