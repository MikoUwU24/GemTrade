"""DuckDB reader for P7.1 gold Parquet files."""

from __future__ import annotations

import datetime
from collections.abc import Mapping, Sequence
from pathlib import Path
from urllib.parse import urlparse

import duckdb
import polars as pl

from gemtrade_data.backtest.metrics import BenchmarkPoint

BARS_SCHEMA: dict[str, pl.DataType] = {
    "symbol": pl.String(),
    "date": pl.Date(),
    "open": pl.Float64(),
    "high": pl.Float64(),
    "low": pl.Float64(),
    "close": pl.Float64(),
    "volume": pl.Int64(),
    "price_scale": pl.Int16(),
    "exchange": pl.String(),
    "kind": pl.String(),
}


def _empty_bars() -> pl.DataFrame:
    return pl.DataFrame(schema=BARS_SCHEMA)


def _warmup_calendar_days(warmup_days: int) -> int:
    if warmup_days <= 0:
        return 0
    return max(warmup_days * 2, warmup_days + 30)


def _strip_file_scheme(uri: str) -> str:
    if uri.startswith("file://"):
        return uri.removeprefix("file://")
    return uri


def _configure_s3(
    con: duckdb.DuckDBPyConnection,
    gold_uri: str,
    storage_options: Mapping[str, object] | None,
) -> None:
    if not gold_uri.startswith("s3://") or not storage_options:
        return
    con.execute("INSTALL httpfs; LOAD httpfs;")
    key = storage_options.get("key")
    secret = storage_options.get("secret")
    if isinstance(key, str) and key:
        con.execute("SET s3_access_key_id = ?", [key])
    if isinstance(secret, str) and secret:
        con.execute("SET s3_secret_access_key = ?", [secret])
    client_kwargs = storage_options.get("client_kwargs")
    if isinstance(client_kwargs, Mapping):
        endpoint = client_kwargs.get("endpoint_url")
        if isinstance(endpoint, str) and endpoint:
            parsed = urlparse(endpoint)
            host = parsed.netloc or endpoint
            con.execute("SET s3_endpoint = ?", [host])
            con.execute("SET s3_use_ssl = ?", [parsed.scheme == "https"])
            con.execute("SET s3_url_style = 'path'")


def _partition_paths(gold_uri: str, start_year: int, end_year: int) -> list[str]:
    root = _strip_file_scheme(gold_uri.rstrip("/"))
    is_local = not gold_uri.startswith("s3://")
    paths: list[str] = []
    for year in range(start_year, end_year + 1):
        candidate = f"{root}/ohlcv_1d/year={year}/part.parquet"
        if is_local:
            if Path(candidate).is_file():
                paths.append(candidate)
        else:
            paths.append(candidate)
    return paths


def load_bars(
    gold_uri: str,
    symbols: Sequence[str],
    start: datetime.date,
    end: datetime.date,
    warmup_days: int = 0,
    storage_options: Mapping[str, object] | None = None,
) -> pl.DataFrame:
    """Load daily OHLCV bars from gold Parquet via DuckDB and scale prices to real units."""
    unique_symbols = sorted(set(symbols))
    if not unique_symbols or end < start:
        return _empty_bars()

    fetch_start = start - datetime.timedelta(days=_warmup_calendar_days(warmup_days))
    part_paths = _partition_paths(gold_uri, fetch_start.year, end.year)
    if not part_paths:
        return _empty_bars()

    root = _strip_file_scheme(gold_uri.rstrip("/"))
    instruments_path = f"{root}/instruments.parquet"
    if not gold_uri.startswith("s3://") and not Path(instruments_path).is_file():
        return _empty_bars()

    con = duckdb.connect()
    try:
        _configure_s3(con, gold_uri, storage_options)
        query = """
            SELECT
                o.symbol,
                o.date,
                o.open / pow(10.0, o.price_scale) AS open,
                o.high / pow(10.0, o.price_scale) AS high,
                o.low / pow(10.0, o.price_scale) AS low,
                o.close / pow(10.0, o.price_scale) AS close,
                o.volume,
                o.price_scale,
                i.exchange,
                i.kind
            FROM read_parquet(?) o
            JOIN read_parquet(?) i ON i.symbol = o.symbol
            WHERE o.symbol IN (SELECT UNNEST(?))
              AND o.date >= ?
              AND o.date <= ?
            ORDER BY o.symbol, o.date
        """
        rows = con.execute(
            query,
            [part_paths, instruments_path, unique_symbols, fetch_start, end],
        ).fetchall()
    finally:
        con.close()

    if not rows:
        return _empty_bars()

    df = pl.DataFrame(rows, schema=BARS_SCHEMA, orient="row")
    if warmup_days <= 0:
        return df.filter(pl.col("date") >= pl.lit(start))

    # Keep at most `warmup_days` bars before `start` per symbol, plus all bars in [start, end].
    warmup_df = (
        df.filter(pl.col("date") < pl.lit(start))
        .group_by("symbol", maintain_order=True)
        .tail(warmup_days)
    )
    in_range_df = df.filter(pl.col("date") >= pl.lit(start))
    return pl.concat([warmup_df, in_range_df]).sort(["symbol", "date"])


def load_benchmark(
    gold_uri: str,
    symbol: str,
    start: datetime.date,
    end: datetime.date,
    storage_options: Mapping[str, object] | None = None,
) -> list[BenchmarkPoint]:
    """Load benchmark daily closes from gold Parquet via DuckDB."""
    df = load_bars(gold_uri, [symbol], start, end, warmup_days=0, storage_options=storage_options)
    if df.is_empty():
        return []
    return [
        BenchmarkPoint(date=row_date.isoformat(), close=float(close))
        for row_date, close in zip(df["date"].to_list(), df["close"].to_list(), strict=True)
    ]
