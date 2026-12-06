import datetime
import os
from collections.abc import Callable, Sequence
from contextlib import nullcontext

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, SAFE_DATABASE_NAME

from gemtrade_data.config import Settings
from gemtrade_data.db.job_runs import JobOutcome
from gemtrade_data.jobs import screener_build as screener_build_module
from gemtrade_data.jobs.screener_build import build_screener
from gemtrade_data.screener.dbt_runner import DbtRunResult

TEST_SYMBOL = "TSTSB"
AS_OF = datetime.date(2030, 6, 10)


def _test_settings() -> Settings:
    url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    return Settings.from_env({"DATABASE_URL": url})


def test_build_screener_failed_nodes_mark_failed(monkeypatch: pytest.MonkeyPatch) -> None:
    recorded_jobs: list[tuple[str, str]] = []

    def fake_run_job(
        conn: object, job: str, partition: str, fn: Callable[[], JobOutcome]
    ) -> JobOutcome:
        recorded_jobs.append((job, partition))
        return fn()

    monkeypatch.setattr(screener_build_module, "connect", lambda _s: nullcontext(object()))
    monkeypatch.setattr(screener_build_module, "run_job", fake_run_job)

    def failing_runner(args: Sequence[str], database_url: str) -> DbtRunResult:
        assert args == ["build", "--select", "+screener_snapshot+"]
        return DbtRunResult(
            success=False,
            failed_nodes=("model.gemtrade.screener_snapshot",),
        )

    settings = Settings.from_env(
        {"DATABASE_URL": "postgres://u:p@localhost:5433/gemtrade_test?sslmode=disable"}
    )
    outcome = build_screener(settings, runner=failing_runner)

    assert outcome.status == "failed"
    assert outcome.rows == 0
    assert outcome.detail["failed_nodes"] == ["model.gemtrade.screener_snapshot"]
    assert recorded_jobs == [("screener_build", "all")]


@pytest.mark.db
def test_build_screener_success_records_rows() -> None:
    settings = _test_settings()
    try:
        conn = psycopg.connect(settings.database_url, autocommit=False, connect_timeout=3)
    except psycopg.OperationalError as exc:
        pytest.skip(f"test database unreachable ({exc}); run `pnpm db:test:prepare`")

    row = conn.execute("SELECT current_database()").fetchone()
    if (row[0] if row else None) != SAFE_DATABASE_NAME:
        conn.close()
        pytest.fail(f"refusing to run screener_build DB test on {row!r}")

    def _cleanup() -> None:
        conn.rollback()
        conn.execute("DROP SCHEMA IF EXISTS gold CASCADE")
        conn.execute("DELETE FROM ohlcv_1d WHERE symbol = %s", (TEST_SYMBOL,))
        conn.execute("DELETE FROM instruments WHERE symbol = %s", (TEST_SYMBOL,))
        conn.execute("DELETE FROM job_runs WHERE job = 'screener_build'")
        conn.commit()

    try:
        _cleanup()
        conn.execute(
            """
            INSERT INTO instruments (symbol, exchange, name, kind, price_scale, status)
            VALUES (%s, 'HOSE', 'Test Screener Build', 'stock', 0, 'listed')
            """,
            (TEST_SYMBOL,),
        )
        conn.execute(
            """
            INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)
            VALUES (%s, %s, 20000, 20000, 20000, 20000, 1000, 'test')
            """,
            (TEST_SYMBOL, AS_OF),
        )
        conn.commit()

        outcome = build_screener(settings)

        assert outcome.status == "success"
        assert outcome.rows > 0
        assert int(str(outcome.detail["rows"])) > 0
        assert outcome.detail["as_of"] == AS_OF.isoformat()
        assert outcome.detail["failed_nodes"] == []

        job_row = conn.execute(
            "SELECT status, rows FROM job_runs"
            " WHERE job = 'screener_build' ORDER BY id DESC LIMIT 1"
        ).fetchone()
        assert job_row == ("success", outcome.rows)
    finally:
        _cleanup()
        conn.close()
