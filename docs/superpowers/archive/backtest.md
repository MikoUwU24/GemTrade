# Backtest (merged spec + plan)

**Status:** `P7.1` (nightly gold Parquet export & `duckdb` dependency) implemented on `feat/p7-1-gold-parquet` (2026-12-07): all checks green (`ruff check src tests`, `ruff format --check src tests`, `mypy src` 100 source files, `pnpm licenses:check` clean incl. `duckdb==2.0.1` MIT, `osv-scanner` on `data/uv.lock` 153 packages / 0 issues, `test_config.py` + `test_orchestration.py` 31 passed, `test_gold_parquet.py` + `test_config.py` 13 passed). `P7.2` (backtest schema, worker/engine, look-ahead guard, API routes, `backtest_done` notification — `F-17`, `BR-100…107`) follows in the next stacked branch (`feat/p7-2-backtest-worker`). Verify against `data/src/gemtrade_data/config.py`, `data/src/gemtrade_data/jobs/gold_parquet.py`, `data/src/gemtrade_data/cli.py`, `data/src/gemtrade_data/orchestration/assets.py`, `data/pyproject.toml`, `infra/.env.example`, `data/tests/test_gold_parquet.py`, `data/tests/test_config.py`, and `data/tests/test_orchestration.py` before relying on this doc.

**Source files merged:**
- `docs/superpowers/plans/2026-12-07-s9-overnight.md` Part D (`P7.1`, Ruling 9)

## Scope & Goal

Export daily OHLCV bars (`ohlcv_1d` joined with `instruments.price_scale`, partitioned by year) and the `instruments` catalog into Parquet files under `GOLD_URI`, so downstream backtests (`P7.2`) can query multi-year market history directly via DuckDB without hitting Postgres.

## Decisions locked

### P7.1 (Gold Parquet Export & DuckDB)

| # | Ruling | Status |
|---|---|---|
| Ruling 9 | New setting `Settings.gold_uri` (`GOLD_URI`, default `DEFAULT_GOLD_URI = "file://./.gold"`), sharing `S3_*` credentials via `Settings.storage_options(uri)`. Dagster asset `gold_parquet` in `EOD_GROUP` (`deps=[indicators_daily]`, included in `nightly_eod`) overwrites `{gold_uri}/ohlcv_1d/year=YYYY/part.parquet` for all years (streamed one year at a time via PyArrow to bound RAM) with columns `symbol, date, open, high, low, close, volume, price_scale` keeping raw scaled integers, plus `{gold_uri}/instruments.parquet` (`symbol, exchange, kind, price_scale, status`). Local `file://` writes go through `<path>.tmp` + `os.replace` for atomic visibility; S3/R2 writes directly (see Gotchas). Added `duckdb>=2.0.1` (`2.0.1`, MIT) to `data/pyproject.toml`. | Implemented (`config.py`, `jobs/gold_parquet.py`, `cli.py`, `orchestration/assets.py`, `pyproject.toml`, `infra/.env.example`) |

## Architecture / File Map

- **Config & Environment**: `data/src/gemtrade_data/config.py` (`DEFAULT_GOLD_URI = "file://./.gold"`, `Settings.gold_uri`, `Settings.storage_options(uri: str | None = None)`), `infra/.env.example` (`GOLD_URI=file://./.gold`), `.gitignore` (`data/.gold/`).
- **Gold Parquet Export Job**: `data/src/gemtrade_data/jobs/gold_parquet.py` (`OHLCV_1D_SCHEMA`, `INSTRUMENTS_SCHEMA`, `_DISTINCT_YEARS_SQL`, `_YEAR_BARS_SQL`, `_INSTRUMENTS_SQL`, `_ohlcv_table`, `_instruments_table`, `_write_parquet`, `export_gold_parquet(conn, settings) -> JobOutcome` with `detail = {"years", "rows", "files"}`).
- **Parquet Layout**:
  - `{gold_uri}/ohlcv_1d/year=YYYY/part.parquet`: `symbol` (`string`), `date` (`date32`), `open`/`high`/`low`/`close`/`volume` (`int64`), `price_scale` (`int16`), ordered by `(symbol, date)`.
  - `{gold_uri}/instruments.parquet`: `symbol`, `exchange`, `kind`, `price_scale` (`int16`), `status`, ordered by `symbol`.
- **CLI**: `data/src/gemtrade_data/cli.py` (`export-gold` subcommand, `_export_gold`, records in `job_runs` under job `"gold_parquet"`, partition `vn_today().isoformat()`, requires only `DATABASE_URL` and no external source credentials).
- **Dagster**: `data/src/gemtrade_data/orchestration/assets.py` (`gold_parquet` asset in `EOD_GROUP`, `deps=[indicators_daily]`, `GOLD_PARQUET_METADATA_KEYS = ("years", "files")`, included in `nightly_eod`).
- **DuckDB Dependency**: `data/pyproject.toml` (`duckdb>=2.0.1`) & `data/uv.lock` (`duckdb==2.0.1`, MIT License, OSV scan clean).
- **Tests**:
  - `data/tests/test_gold_parquet.py` (`@pytest.mark.db`, `test_export_gold_parquet_partitions_schema_idempotency_and_duckdb`: verifies 2-year partitioning, Arrow dtypes including `close: int64` and `price_scale: int16`, `instruments.parquet`, idempotent overwrite on rerun, zero leftover `.tmp` files, `finally` cleanup of `TSTG1`/`TSTG2`, and `duckdb.sql("SELECT count(*) FROM read_parquet(...) ...")`).
  - `data/tests/test_config.py` (`test_from_env_defaults`, `test_gold_uri_override_and_empty_fallback`).
  - `data/tests/test_orchestration.py` (`EOD_ASSETS`, `test_gold_parquet_depends_on_indicators_daily`, `test_nightly_materializes_in_order`, `test_definitions_load`).

## Key Gotchas

- **S3/R2 non-atomic rename**: For local `file://` (`LocalFileSystem`), `_write_parquet` writes to `<path>.tmp` and swaps via `os.replace` (unlinking `.tmp` on any exception) so concurrent readers never see partial files. On S3/R2 object stores, server-side rename is a non-atomic copy+delete whereas single-object PUT is atomic, so `_write_parquet` writes directly to the target path for non-local filesystems.
- **DuckDB 2.0.1 API change**: `duckdb==2.0.1` removed `DuckDBPyRelation.fetchone()`. Downstream backtest code (`P7.2`) should use `.fetchall()` (or `.limit(1).fetchall()`).
- **Full-history overwrite by year**: `export_gold_parquet` streams one year at a time to keep RAM bounded and overwrites all year partitions on every run so DNSE historical re-adjustments from `refresh-daily` propagate cleanly to gold Parquet.
- **Raw scaled integers**: `ohlcv_1d` Parquet keeps integer prices plus `price_scale` (consistent with ADR-14); consumers divide by `10^price_scale` for real units.
- **Deferred to `P7.2` (`feat/p7-2-backtest-worker`)**: `backtest_runs` / `backtest_results` tables, Python backtest worker & engine, look-ahead guard, API routes, and `backtest_done` notifications (`F-17`, `BR-100…107`, Rulings 10–13).
