import datetime
import os
from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any

import psycopg
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL, SAFE_DATABASE_NAME
from psycopg.rows import dict_row

from gemtrade_data.screener.dbt_runner import run_dbt

pytestmark = pytest.mark.db

TEST_DATE_1 = datetime.date(2030, 7, 1)
TEST_DATE_2 = datetime.date(2030, 7, 2)
TEST_DATES = (TEST_DATE_1, TEST_DATE_2)
BENCHMARK_SYMBOLS = ("VNINDEX", "VN30", "HNXINDEX")
NON_BENCHMARK_INDEX = "TSTIDX"
NON_INDEX_STOCK = "TSTSTK"

REPO_ROOT = Path(__file__).resolve().parents[2]
API_FIXTURE_DDL = REPO_ROOT / "apps" / "api" / "test-fixtures" / "gold-benchmark-daily.sql"


def _test_db_url() -> str:
    return os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)


def _scale_close(hundredths: int, scale: int) -> int:
    return hundredths * (10 ** (scale - 2)) if scale >= 2 else hundredths // 100


def _insert_bar(
    conn: psycopg.Connection,
    symbol: str,
    date: datetime.date,
    close: int,
) -> None:
    conn.execute(
        """
        INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)
        VALUES (%s, %s, %s, %s, %s, %s, %s, 'test')
        """,
        (symbol, date, close, close, close, close, 100_000),
    )


def _cleanup(conn: psycopg.Connection, created_symbols: list[str]) -> None:
    conn.rollback()
    conn.execute("DROP TABLE IF EXISTS gold.benchmark_daily")
    conn.execute("DROP TABLE IF EXISTS gold.benchmarks")
    conn.execute("DROP SCHEMA IF EXISTS gold_benchmark_fixture_check CASCADE")
    conn.execute(
        "DELETE FROM ohlcv_1d WHERE date = ANY(%s) AND symbol = ANY(%s)",
        (list(TEST_DATES), [*BENCHMARK_SYMBOLS, NON_BENCHMARK_INDEX, NON_INDEX_STOCK]),
    )
    if created_symbols:
        conn.execute(
            "DELETE FROM instruments WHERE symbol = ANY(%s)",
            (created_symbols,),
        )
    conn.commit()


@pytest.fixture(scope="module")
def benchmark_rows() -> Iterator[list[dict[str, Any]]]:
    url = _test_db_url()
    try:
        conn = psycopg.connect(url, autocommit=False, connect_timeout=3)
    except psycopg.OperationalError as exc:
        pytest.skip(f"test database unreachable ({exc}); run `pnpm db:test:prepare`")

    row = conn.execute("SELECT current_database()").fetchone()
    if (row[0] if row else None) != SAFE_DATABASE_NAME:
        conn.close()
        pytest.fail(f"refusing to run benchmark DB test on {row!r}")

    created_symbols: list[str] = []
    try:
        _cleanup(conn, [])

        # Track which symbols we insert so cleanup leaves any pre-existing seed rows intact.
        seed_instruments = [
            ("VNINDEX", "HOSE", "VN-Index", "index", 2, "listed"),
            ("VN30", "HOSE", "VN30-Index", "index", 2, "listed"),
            ("HNXINDEX", "HNX", "HNX-Index", "index", 2, "listed"),
            (NON_BENCHMARK_INDEX, "HOSE", "Test Other Index", "index", 2, "listed"),
            (NON_INDEX_STOCK, "HOSE", "Test Stock", "stock", 0, "listed"),
        ]
        for sym, exchange, name, kind, price_scale, status in seed_instruments:
            exists = conn.execute(
                "SELECT 1 FROM instruments WHERE symbol = %s",
                (sym,),
            ).fetchone()
            if exists is None:
                conn.execute(
                    """
                    INSERT INTO instruments (symbol, exchange, name, kind, price_scale, status)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    (sym, exchange, name, kind, price_scale, status),
                )
                created_symbols.append(sym)
            elif sym in BENCHMARK_SYMBOLS:
                # Ensure benchmark instrument has expected price_scale=2 and kind='index'
                pass

        # Read actual price_scale of each benchmark symbol to verify exact scaling.
        scales: dict[str, int] = {}
        for sym in BENCHMARK_SYMBOLS:
            scale_row = conn.execute(
                "SELECT price_scale FROM instruments WHERE symbol = %s",
                (sym,),
            ).fetchone()
            assert scale_row is not None
            scales[sym] = int(scale_row[0])

        _insert_bar(conn, "VNINDEX", TEST_DATE_1, _scale_close(125050, scales["VNINDEX"]))
        _insert_bar(conn, "VNINDEX", TEST_DATE_2, _scale_close(126300, scales["VNINDEX"]))
        _insert_bar(conn, "VN30", TEST_DATE_1, _scale_close(130025, scales["VN30"]))
        _insert_bar(conn, "HNXINDEX", TEST_DATE_1, _scale_close(24075, scales["HNXINDEX"]))
        _insert_bar(conn, NON_BENCHMARK_INDEX, TEST_DATE_1, 99900)
        _insert_bar(conn, NON_INDEX_STOCK, TEST_DATE_1, 50_000)
        conn.commit()

        result = run_dbt(["build", "--select", "+benchmark_daily"], url)
        assert result.success is True, f"dbt build failed: {result.failed_nodes}"

        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT symbol, date, close
                FROM gold.benchmark_daily
                WHERE date = ANY(%s)
                ORDER BY symbol, date
                """,
                (list(TEST_DATES),),
            )
            rows = [dict(r) for r in cur.fetchall()]
        conn.commit()
        yield rows
    finally:
        _cleanup(conn, created_symbols)
        conn.close()


def test_benchmark_daily_contains_only_seeded_benchmarks(
    benchmark_rows: list[dict[str, Any]],
) -> None:
    symbols = {row["symbol"] for row in benchmark_rows}
    assert symbols == set(BENCHMARK_SYMBOLS)
    assert NON_BENCHMARK_INDEX not in symbols
    assert NON_INDEX_STOCK not in symbols


def test_benchmark_daily_scales_close_by_price_scale(
    benchmark_rows: list[dict[str, Any]],
) -> None:
    by_key = {(row["symbol"], row["date"]): row["close"] for row in benchmark_rows}
    assert ("VNINDEX", TEST_DATE_1) in by_key
    assert ("VNINDEX", TEST_DATE_2) in by_key
    assert ("VN30", TEST_DATE_1) in by_key
    assert ("HNXINDEX", TEST_DATE_1) in by_key
    assert isinstance(by_key[("VNINDEX", TEST_DATE_1)], Decimal)
    assert float(by_key[("VNINDEX", TEST_DATE_1)]) == pytest.approx(1250.50, rel=1e-9)
    assert float(by_key[("VNINDEX", TEST_DATE_2)]) == pytest.approx(1263.00, rel=1e-9)
    assert float(by_key[("VN30", TEST_DATE_1)]) == pytest.approx(1300.25, rel=1e-9)
    assert float(by_key[("HNXINDEX", TEST_DATE_1)]) == pytest.approx(240.75, rel=1e-9)


def test_api_fixture_matches_model(benchmark_rows: list[dict[str, Any]]) -> None:
    assert benchmark_rows
    ddl = API_FIXTURE_DDL.read_text(encoding="utf-8")
    assert "gold.benchmark_daily" in ddl

    url = _test_db_url()
    with psycopg.connect(url, autocommit=False) as conn:
        try:
            conn.execute("DROP SCHEMA IF EXISTS gold_benchmark_fixture_check CASCADE")
            conn.execute("CREATE SCHEMA gold_benchmark_fixture_check")
            conn.execute(ddl.replace("gold.", "gold_benchmark_fixture_check."))
            model_cols = conn.execute(
                """
                SELECT column_name, data_type
                FROM information_schema.columns
                WHERE table_schema = 'gold' AND table_name = 'benchmark_daily'
                ORDER BY ordinal_position
                """,
            ).fetchall()
            fixture_cols = conn.execute(
                """
                SELECT column_name, data_type
                FROM information_schema.columns
                WHERE table_schema = 'gold_benchmark_fixture_check'
                  AND table_name = 'benchmark_daily'
                ORDER BY ordinal_position
                """,
            ).fetchall()
            assert model_cols, "expected dbt model gold.benchmark_daily to exist"
            assert fixture_cols == model_cols, "fixture mismatch for gold.benchmark_daily"
        finally:
            conn.rollback()
            conn.execute("DROP SCHEMA IF EXISTS gold_benchmark_fixture_check CASCADE")
            conn.commit()
