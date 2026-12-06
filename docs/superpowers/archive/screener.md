# Screener Gold Layer (merged spec + plan)

**Status:** Implemented on `feat/p6-2-screener` (2026-12-06); dev DB build verified (`1,541` rows, `as_of = 2026-12-04`, 6 symbols with non-null P/E; FPT/VCB/SSI/BVH cross-checked against 4Q `isa22` in `financial_statements`); API and web screener UI remain for S9 (`F-14` ⬜, `BR-81` 🟡, `BR-82` 🟡). Verify against `data/dbt/`, `data/src/gemtrade_data/screener/dbt_runner.py`, `data/src/gemtrade_data/jobs/screener_build.py`, `data/src/gemtrade_data/realtime/bars_repo.py`, `data/src/gemtrade_data/orchestration/{assets,definitions}.py`, and `db/migrations/20270322000001_latest_prices.sql` before relying on this doc.

**Source files merged:** `docs/superpowers/plans/2026-12-06-p6-2-screener-snapshot.md` (plan for `P6.2`, `ADR-26`, `F-14`, `BR-81`, `BR-82`).

## Scope & Goal

Materialize a nightly gold-layer table `gold.screener_snapshot` (one row per listed/suspended stock or ETF) with precomputed TTM fundamental ratios and daily technical signals, plus daily history in `gold.screener_snapshot_history`, so the S9 screener API can query in milliseconds. Keep intraday price-dependent fields (`BR-81`) out of dbt by maintaining `public.latest_prices` atomically alongside `ohlcv_1m` bar flushes.

## Decisions locked

| # | Ruling | Status |
|---|---|---|
| R1 | dbt owns schema `gold`; dbmate owns `public` (no migrations in `gold`, no dbt models in `public`). Macro `generate_schema_name` preserves `gold` without `gold_gold` prefix. Kysely codegen continues to introspect `public.*` only. | Implemented (`ADR-26`) |
| R2 | dbt runs in-process via `dbtRunner` through `run_dbt(args, database_url)`; `dbt_env_from_url` splits `DATABASE_URL` into `DBT_PG_*` env vars for `profiles.yml` (`env_var()`). No passwords in files; URL never logged. | Implemented (`dbt_runner.py`) |
| R3 | No `dagster-dbt`; single Dagster asset `screener_snapshot` in group `screener`. Model lineage viewed via `dbt docs generate`. | Implemented |
| R4 | Only `dbt-core` (`1.12.8`) and `dbt-postgres` (`1.11.0`) added alongside `dagster>=1.13.31`; OSV-Scanner clean on `data/uv.lock`. | Implemented |
| R5 | `as_of` = `max(ohlcv_1d.date)` across `kind IN ('stock', 'etf')`. Suspended/illiquid symbols with no bar on `as_of` still get a row using their latest bar `price_date <= as_of`. | Implemented (`int_technicals.sql`) |
| R6 | BR-82 formulas: strict `NULL` on missing quarter in 4-quarter chain, non-positive denominators (`eps_ttm`, `equity`, `total_assets`, `revenue_ttm`, prior YoY quarter), ETFs/missing `company_profiles`, and `gross_margin` for non-`normal` companies. Ratios stored as decimals (`0.15` = 15%). Revenue item mapped via seed `revenue_items.csv` (`normal`/`securities` → `isa3`, `bank` → `isb38`, `insurance` → `isi64`). | Implemented (`int_fundamentals_ttm.sql`, `screener_snapshot.sql`) |
| R7 | Technical signals at `price_date`: `rsi14`, `sma200`, `above_sma200`, `golden_cross_5d` (5 sessions up to `price_date`), `macd_cross_up`, `vol_ratio_20d`. `NULL` indicator → `NULL` signal (never `false`). | Implemented (`int_technicals.sql`) |
| R8 | `gold.screener_snapshot_history` is a standard incremental table (`unique_key = ['as_of', 'symbol']`, `delete+insert`), not a partitioned table or hypertable (~400k rows/year). | Implemented (`ADR-26`) |
| R9 | `public.latest_prices` upserted in the same transaction as `upsert_bars_1m` inside `PgProcessorStore.upsert_bars`, keeping the newest `ts` per symbol (`WHERE EXCLUDED.ts >= latest_prices.ts`); crypto symbols absent from `instruments` skipped like `ohlcv_1m`. | Implemented (`20270322000001_latest_prices.sql`, `bars_repo.py`, `processor.py`) |
| R10 | Scheduled at `30 20 * * 1-5` (`Asia/Ho_Chi_Minh`) via `screener_build_schedule`, after `nightly_eod` (16:00) and the start of `financials_sync` (19:00). | Implemented (`definitions.py`) |

## Architecture / File Map

- **Realtime `latest_prices` (`BR-81`)**: `db/migrations/20270322000001_latest_prices.sql`, `data/src/gemtrade_data/realtime/bars_repo.py` (`upsert_latest_prices`), `data/src/gemtrade_data/realtime/processor.py` (`PgProcessorStore.upsert_bars`), `packages/db/src/schema.ts`.
- **dbt runner & project (`ADR-26`)**: `data/src/gemtrade_data/screener/dbt_runner.py` (`DBT_PROJECT_DIR`, `dbt_env_from_url`, `run_dbt`), `data/dbt/{dbt_project.yml,profiles.yml}`, `data/dbt/macros/generate_schema_name.sql`, `data/dbt/models/sources.yml`, `data/dbt/seeds/revenue_items.csv`.
- **dbt models & tests (`BR-82`)**: `data/dbt/models/staging/stg_quarterly_items.sql` (view), `data/dbt/models/intermediate/{int_fundamentals_ttm,int_technicals}.sql` (views), `data/dbt/models/gold/screener_snapshot.sql` (table), `data/dbt/models/gold/screener_snapshot_history.sql` (incremental), `data/dbt/models/gold/schema.yml`, `data/dbt/tests/assert_pe_null_when_eps_non_positive.sql`.
- **Job, Dagster & CLI**: `data/src/gemtrade_data/jobs/screener_build.py` (`build_screener`), `data/src/gemtrade_data/orchestration/assets.py` (`SCREENER_GROUP`, `screener_snapshot`), `data/src/gemtrade_data/orchestration/definitions.py` (`screener_build`, `screener_build_schedule`), `data/src/gemtrade_data/cli.py` (`build-screener`).
- **Tests**: `data/tests/test_bars_repo.py`, `data/tests/test_dbt_runner.py`, `data/tests/test_screener_snapshot.py`, `data/tests/test_screener_build.py`, `data/tests/test_orchestration.py`.

## Key Gotchas

- **Locking during dbt rebuilds**: `gold.screener_snapshot` is materialized as a `table` (drop/swap), requiring an `AccessExclusiveLock`. Long-lived uncommitted read transactions on `gold.screener_snapshot` block `dbt build` — always commit/close read transactions promptly (caught during Task 3 test fixture development).
- **Zero-omission convention (`P6.1` R4)**: `financial_statements` omits zero cells, so 4-quarter consecutiveness is evaluated on distinct reported quarters (`max(period_index) - min(period_index) = 3` and `count = 4`), not on non-null counts of individual line items.
- **Reported quarter follows the income statement**: `latest_fiscal_year` / `latest_fiscal_quarter` label the quarter that ends the TTM and YoY window (newest quarter with income-statement rows). A newer balance sheet still supplies `equity` / `total_assets`, but does not move the label (review fix after Gemini's implementation).
- **`price` keeps the instrument's scale**: `round(close / 10^price_scale, price_scale)`, so stocks (`price_scale = 0`) store whole VND (`46800`, not `46800.0000000000000000`). Ratios (`pe`, `pb`, ...) keep full numeric precision; the API rounds for display.
- **No external dbt packages**: `packages.yml` is intentionally absent; `data/dbt/{target,logs,dbt_packages}/` are gitignored.
