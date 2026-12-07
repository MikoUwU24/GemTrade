import datetime
import os
from pathlib import Path

import duckdb
import psycopg
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL

from gemtrade_data.config import Settings
from gemtrade_data.db.repo import upsert_daily_bars, upsert_instruments
from gemtrade_data.domain import DailyBar, InstrumentInfo
from gemtrade_data.jobs.gold_parquet import export_gold_parquet

TEST_SYMBOLS = ("TSTG1", "TSTG2")


def _settings(gold_dir: Path) -> Settings:
    return Settings.from_env(
        {
            "DATABASE_URL": os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL),
            "GOLD_URI": f"file://{gold_dir}",
        }
    )


def _seed_test_rows(conn: psycopg.Connection) -> None:
    upsert_instruments(
        conn,
        [
            InstrumentInfo("TSTG1", "HOSE", "Test Gold One", "stock", 0),
            InstrumentInfo("TSTG2", "HNX", "Test Gold Two", "future", 1),
        ],
    )
    upsert_daily_bars(
        conn,
        [
            DailyBar("TSTG1", datetime.date(2029, 12, 28), 25000, 26000, 24500, 25500, 1000, "tst"),
            DailyBar("TSTG1", datetime.date(2029, 12, 29), 25500, 26200, 25100, 26000, 1500, "tst"),
            DailyBar("TSTG1", datetime.date(2030, 1, 2), 26000, 27000, 25800, 26800, 2000, "tst"),
            DailyBar("TSTG2", datetime.date(2030, 1, 3), 13000, 13200, 12900, 13150, 500, "tst"),
        ],
    )


def _cleanup_test_rows(conn: psycopg.Connection) -> None:
    conn.execute("DELETE FROM ohlcv_1d WHERE symbol = ANY(%s)", (list(TEST_SYMBOLS),))
    conn.execute("DELETE FROM instruments WHERE symbol = ANY(%s)", (list(TEST_SYMBOLS),))


@pytest.mark.db
def test_export_gold_parquet_partitions_schema_idempotency_and_duckdb(
    db_conn: psycopg.Connection, tmp_path: Path
) -> None:
    settings = _settings(tmp_path)
    try:
        _seed_test_rows(db_conn)

        outcome = export_gold_parquet(db_conn, settings)

        assert outcome.status == "success"
        assert outcome.rows == 4
        assert outcome.detail == {"years": 2, "rows": 4, "files": 3}

        part_2029 = tmp_path / "ohlcv_1d" / "year=2029" / "part.parquet"
        part_2030 = tmp_path / "ohlcv_1d" / "year=2030" / "part.parquet"
        instruments_file = tmp_path / "instruments.parquet"
        assert part_2029.is_file()
        assert part_2030.is_file()
        assert instruments_file.is_file()

        table_2029 = pq.read_table(part_2029)
        table_2030 = pq.read_table(part_2030)
        assert table_2029.column_names == [
            "symbol",
            "date",
            "open",
            "high",
            "low",
            "close",
            "volume",
            "price_scale",
        ]
        assert table_2029.schema.field("symbol").type == pa.string()
        assert table_2029.schema.field("date").type == pa.date32()
        assert table_2029.schema.field("open").type == pa.int64()
        assert table_2029.schema.field("high").type == pa.int64()
        assert table_2029.schema.field("low").type == pa.int64()
        assert table_2029.schema.field("close").type == pa.int64()
        assert table_2029.schema.field("volume").type == pa.int64()
        assert table_2029.schema.field("price_scale").type == pa.int16()

        rows_2029 = [r for r in table_2029.to_pylist() if r["symbol"].startswith("TST")]
        rows_2030 = [r for r in table_2030.to_pylist() if r["symbol"].startswith("TST")]
        assert len(rows_2029) == 2
        assert len(rows_2030) == 2
        assert rows_2029[0]["close"] == 25500
        assert rows_2029[0]["price_scale"] == 0
        assert rows_2030[1]["symbol"] == "TSTG2"
        assert rows_2030[1]["close"] == 13150
        assert rows_2030[1]["price_scale"] == 1

        inst_table = pq.read_table(instruments_file)
        assert inst_table.column_names == ["symbol", "exchange", "kind", "price_scale", "status"]
        inst_rows = [r for r in inst_table.to_pylist() if r["symbol"].startswith("TST")]
        assert inst_rows == [
            {
                "symbol": "TSTG1",
                "exchange": "HOSE",
                "kind": "stock",
                "price_scale": 0,
                "status": "listed",
            },
            {
                "symbol": "TSTG2",
                "exchange": "HNX",
                "kind": "future",
                "price_scale": 1,
                "status": "listed",
            },
        ]

        # Re-run overwrites cleanly without duplicating rows.
        rerun = export_gold_parquet(db_conn, settings)
        assert rerun.status == "success"
        assert rerun.rows == 4
        assert rerun.detail == {"years": 2, "rows": 4, "files": 3}
        assert pq.read_table(part_2029).num_rows == 2
        assert pq.read_table(part_2030).num_rows == 2

        # No .tmp files left behind anywhere under tmp_path.
        assert list(tmp_path.rglob("*.tmp")) == []

        # DuckDB can query the Hive-partitioned Parquet directly.
        glob_pattern = f"{tmp_path}/ohlcv_1d/year=*/part.parquet"
        duck_rows = duckdb.sql(
            f"SELECT count(*) FROM read_parquet('{glob_pattern}') WHERE symbol LIKE 'TST%'"
        ).fetchall()
        assert duck_rows == [(4,)]
    finally:
        _cleanup_test_rows(db_conn)
