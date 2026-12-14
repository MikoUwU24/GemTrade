import contextlib
import os
from collections.abc import Sequence
from datetime import date

import fsspec
import psycopg
import pyarrow as pa
import pyarrow.parquet as pq
from fsspec.implementations.local import LocalFileSystem

from gemtrade_data.config import Settings
from gemtrade_data.db.job_runs import JobOutcome

OHLCV_1D_SCHEMA = pa.schema(
    [
        ("symbol", pa.string()),
        ("date", pa.date32()),
        ("open", pa.int64()),
        ("high", pa.int64()),
        ("low", pa.int64()),
        ("close", pa.int64()),
        ("volume", pa.int64()),
        ("price_scale", pa.int16()),
    ]
)

INSTRUMENTS_SCHEMA = pa.schema(
    [
        ("symbol", pa.string()),
        ("exchange", pa.string()),
        ("kind", pa.string()),
        ("price_scale", pa.int16()),
        ("status", pa.string()),
    ]
)

_DISTINCT_YEARS_SQL = """
SELECT DISTINCT EXTRACT(YEAR FROM o.date)::int AS year
FROM ohlcv_1d o
JOIN instruments i ON i.symbol = o.symbol
WHERE i.market = 'vn'
ORDER BY year
"""

_YEAR_BARS_SQL = """
SELECT o.symbol, o.date, o.open, o.high, o.low, o.close, o.volume, i.price_scale
FROM ohlcv_1d o
JOIN instruments i ON i.symbol = o.symbol
WHERE i.market = 'vn' AND o.date >= %s AND o.date < %s
ORDER BY o.symbol, o.date
"""

_INSTRUMENTS_SQL = """
SELECT symbol, exchange, kind, price_scale, status
FROM instruments
WHERE market = 'vn'
ORDER BY symbol
"""


def _ohlcv_table(rows: Sequence[tuple[object, ...]]) -> pa.Table:
    if not rows:
        return OHLCV_1D_SCHEMA.empty_table()
    symbols, dates, opens, highs, lows, closes, volumes, scales = zip(*rows, strict=True)
    return pa.table(
        {
            "symbol": symbols,
            "date": dates,
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": volumes,
            "price_scale": scales,
        },
        schema=OHLCV_1D_SCHEMA,
    )


def _instruments_table(rows: Sequence[tuple[object, ...]]) -> pa.Table:
    if not rows:
        return INSTRUMENTS_SCHEMA.empty_table()
    symbols, exchanges, kinds, scales, statuses = zip(*rows, strict=True)
    return pa.table(
        {
            "symbol": symbols,
            "exchange": exchanges,
            "kind": kinds,
            "price_scale": scales,
            "status": statuses,
        },
        schema=INSTRUMENTS_SCHEMA,
    )


def _write_parquet(
    uri: str,
    table: pa.Table,
    storage_options: dict[str, object] | None,
) -> None:
    fs, path = fsspec.core.url_to_fs(uri, **(storage_options or {}))
    parent = path.rsplit("/", 1)[0] if "/" in path else ""
    if parent:
        fs.makedirs(parent, exist_ok=True)
    if isinstance(fs, LocalFileSystem):
        tmp_path = f"{path}.tmp"
        try:
            with fs.open(tmp_path, "wb") as handle:
                pq.write_table(table, handle)
            os.replace(tmp_path, path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(tmp_path)
            raise
        return
    # Object stores (S3/R2) have atomic PUT per object and non-atomic rename, so write directly.
    with fs.open(path, "wb") as handle:
        pq.write_table(table, handle)


def export_gold_parquet(conn: psycopg.Connection, settings: Settings) -> JobOutcome:
    """Export `ohlcv_1d` (partitioned by year) and `instruments` to gold Parquet files."""
    root_uri = settings.gold_uri.rstrip("/")
    storage_options = settings.storage_options(settings.gold_uri)

    year_rows = conn.execute(_DISTINCT_YEARS_SQL).fetchall()
    years = [int(row[0]) for row in year_rows]

    total_rows = 0
    files_written = 0
    for year in years:
        bars = conn.execute(_YEAR_BARS_SQL, (date(year, 1, 1), date(year + 1, 1, 1))).fetchall()
        table = _ohlcv_table(bars)
        part_uri = f"{root_uri}/ohlcv_1d/year={year}/part.parquet"
        _write_parquet(part_uri, table, storage_options)
        total_rows += table.num_rows
        files_written += 1

    inst_rows = conn.execute(_INSTRUMENTS_SQL).fetchall()
    _write_parquet(
        f"{root_uri}/instruments.parquet",
        _instruments_table(inst_rows),
        storage_options,
    )
    files_written += 1

    return JobOutcome(
        rows=total_rows,
        status="success",
        detail={
            "years": len(years),
            "rows": total_rows,
            "files": files_written,
        },
    )
