import os
from collections.abc import Iterator

import psycopg
import pytest

SAFE_DATABASE_NAME = "gemtrade_test"
DEFAULT_TEST_DATABASE_URL = (
    "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable"
)
TRUNCATE_SQL = (
    "TRUNCATE ohlcv_1d, cw_details, future_details, instruments, trading_calendar, job_runs CASCADE"
)


@pytest.fixture
def db_conn() -> Iterator[psycopg.Connection]:
    # Never falls back to DATABASE_URL: run_job commits, so the TRUNCATE below would
    # permanently wipe whatever database it points at.
    url = os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    try:
        conn = psycopg.connect(url, autocommit=False, connect_timeout=3)
    except psycopg.OperationalError as exc:
        pytest.skip(f"test database unreachable ({exc}); run `pnpm db:test:prepare`")
    try:
        row = conn.execute("SELECT current_database()").fetchone()
        database_name = row[0] if row else None
        if database_name != SAFE_DATABASE_NAME:
            pytest.fail(
                f"refusing to TRUNCATE database {database_name!r}; expected {SAFE_DATABASE_NAME!r}"
            )
        conn.execute(TRUNCATE_SQL)
        yield conn
    finally:
        conn.rollback()
        conn.close()
