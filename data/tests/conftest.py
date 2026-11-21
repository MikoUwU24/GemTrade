import os
from collections.abc import Iterator

import psycopg
import pytest

from gemtrade_data.config import Settings
from gemtrade_data.db.connection import connect

SAFE_DATABASE_NAME = "gemtrade"
TRUNCATE_SQL = (
    "TRUNCATE ohlcv_1d, cw_details, future_details, instruments, trading_calendar, job_runs CASCADE"
)


@pytest.fixture
def db_conn() -> Iterator[psycopg.Connection]:
    if not os.environ.get("DATABASE_URL"):
        pytest.skip("DATABASE_URL is not set")
    conn = connect(Settings.from_env())
    try:
        row = conn.execute("SELECT current_database()").fetchone()
        database_name = row[0] if row else None
        if database_name != SAFE_DATABASE_NAME:
            pytest.fail(f"refusing to TRUNCATE database {database_name!r}; expected 'gemtrade'")
        conn.execute(TRUNCATE_SQL)
        yield conn
    finally:
        conn.rollback()
        conn.close()
