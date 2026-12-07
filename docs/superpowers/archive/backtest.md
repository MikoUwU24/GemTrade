# Backtest (merged spec + plan)

**Status:** `P7.1` (nightly gold Parquet export & `duckdb`) and `P7.2` (backtest contracts, migrations, API routes, causal Python engine, `backtest-worker` with `SKIP LOCKED` queue & retention, `backtest_done` notifications — `F-17` 🟡, `BR-100…105` ✅, `BR-106` 🟡, `BR-107` ✅, `ADR-27`) implemented on stacked branches `feat/p7-1-gold-parquet` → `feat/p7-2-backtest-worker` (2026-12-07). Web UI (`P7.3`, S10) remains pending. Verify against the files in the Architecture / File Map below before relying on this doc.

**Source files merged:**
- `docs/superpowers/plans/2026-12-07-s9-overnight.md` Part D (`P7.1`, Ruling 9) & Part E (`P7.2`, Rulings 10–13)

## Scope & Goal

1. **P7.1:** Export daily OHLCV bars (`ohlcv_1d` joined with `instruments.price_scale`, partitioned by year) and `instruments` into Parquet files under `GOLD_URI`, so backtests query multi-year history via DuckDB without hitting Postgres.
2. **P7.2:** End-to-end backend backtesting (`F-17`, `BR-100…107`): Zod/Pydantic contracts, `backtest_runs`/`backtest_results` tables, API enqueue/list/detail with daily limit and universe resolution, causal Polars + daily event-loop Python engine with look-ahead & market-rule tests, and `gemtrade-data backtest-worker` with `FOR UPDATE SKIP LOCKED`, 120s timeout, 20-result retention, and `backtest_done` notifications.

## Decisions locked

### P7.1 (Gold Parquet Export & DuckDB)

| # | Ruling | Status |
|---|---|---|
| Ruling 9 | `Settings.gold_uri` (`GOLD_URI`, default `DEFAULT_GOLD_URI = "file://./.gold"`), sharing `S3_*` via `Settings.storage_options(uri)`. Dagster asset `gold_parquet` (`EOD_GROUP`, `deps=[indicators_daily]`, in `nightly_eod`) overwrites `{gold_uri}/ohlcv_1d/year=YYYY/part.parquet` (streamed by year via PyArrow) keeping raw scaled int prices + `price_scale`, plus `{gold_uri}/instruments.parquet`. Local writes use `<path>.tmp` + `os.replace`; S3 writes directly. Added `duckdb>=2.0.1` (`2.0.1`, MIT). | Implemented (`config.py`, `jobs/gold_parquet.py`, `cli.py`, `orchestration/assets.py`, `pyproject.toml`, `infra/.env.example`) |

### P7.2 (Backtest API, Engine & Worker — ADR-27)

| # | Ruling | Status |
|---|---|---|
| Ruling 10 | **Dividends (closes BR-102 open question, ADR-27):** `ohlcv_1d` uses DNSE adjusted prices (already reflecting dividends/splits), so backtest does **not** add cash dividends separately. Documented in ADR-27 and `BACKTEST_DISCLAIMER`. | Implemented (`docs/architecture.md`, `packages/contracts/src/backtest.ts`) |
| Ruling 11 | **Universe resolution in TS API:** `resolveBacktestUniverse` resolves `symbol` / `watchlist` / `screen` in `apps/api` at enqueue time, restricts to `instruments.kind IN ('stock', 'etf')` (BR-107), truncates > 100 symbols by `market_cap DESC` (`universe_truncated`), prefers `gold.screener_snapshot_history` at `from` for screens (falling back to live snapshot with `survivorship_bias`), and stores symbols in `backtest_runs.resolved_symbols text[]` (keeping `spec` pure `BacktestSpec`). | Implemented (`apps/api/src/backtest/resolve-universe.ts`, `db/migrations/20270426000001_backtests.sql`) |
| Ruling 12 | **Causal engine:** `load_bars` reads gold Parquet via DuckDB (`.fetchall()`, avoiding removed `.fetchone()` in DuckDB 2.0.1) and divides by `10^price_scale`. `evaluate_signals` computes indicators via `compute_indicator` (warm-up masked like `IndicatorBank`) and evaluates `crosses_above`/`crosses_below` matching `alerts/evaluator.py`. Daily event loop fills day `t` signals at `open[t+1]` (no fill on final day), enforces lot 100, T+2 sessions before sell, `price_band` ceiling/floor blocks, `CostModel`/`DatedCostSchedule` (`ceil_bps` verified against `packages/contracts/fixtures/rules/fees.json`), `positionPctNav`, `maxPositions`, TP/SL/maxHold/signal exits, and BR-90 metrics via `compute_metrics`. | Implemented (`data/src/gemtrade_data/backtest/{data,signals,costs,engine}.py`) |
| Ruling 13 | **Queue, limits & worker:** `POST /backtests` enforces 10 runs/user/VN day (`BACKTEST_DAILY_RUNS`, `SELECT ... FOR UPDATE` on `users`, `429 BACKTEST_DAILY_LIMIT`). `backtest-worker` claims via `FOR UPDATE SKIP LOCKED`, enforces 120 s timeout via `ThreadPoolExecutor(max_workers=1)` (`error = "timeout"`), retains latest 20 `backtest_results` per user (preserving `backtest_runs` for daily limit accuracy), emits `backtest_done` notification (`dedupe_key = backtest:{runId}`) + `user:{userId}` pub/sub. CLI `gemtrade-data backtest-worker [--once]`, Compose service `backtest-worker` in profile `batch`. | Implemented (`apps/api/src/backtest/`, `data/src/gemtrade_data/backtest/worker.py`, `cli.py`, `infra/docker-compose.yml`) |

## Architecture / File Map

- **Gold Parquet (P7.1)**: `data/src/gemtrade_data/config.py`, `data/src/gemtrade_data/jobs/gold_parquet.py`, `data/src/gemtrade_data/orchestration/assets.py` (`gold_parquet`), `data/src/gemtrade_data/cli.py` (`export-gold`).
- **Migrations & Contracts (P7.2)**:
  - `db/migrations/20270426000001_backtests.sql` (`backtest_runs`, `backtest_results`), `db/migrations/20270426000002_notification_backtest_done.sql`.
  - `packages/contracts/src/backtest.ts` (`BACKTEST_MAX_YEARS`, `BACKTEST_MAX_SYMBOLS`, `BACKTEST_DAILY_RUNS`, `BACKTEST_KEEP_RESULTS`, `BACKTEST_DISCLAIMER`, `backtestSpecSchema`, `backtestResultSchema`, etc.), `packages/contracts/src/notifications.ts` (`backtest_done`), `data/src/gemtrade_data/contracts/_generated.py`.
  - Notification copy/templates: `apps/worker/src/notifier/{email-templates,send}.ts`, `apps/web/src/notifications/notification-text.ts`, `apps/web/src/auth/error-messages.ts`.
- **API (P7.2)**: `apps/api/src/backtest/{resolve-universe,queries,routes}.ts`, registered in `apps/api/src/app.ts` (`POST /backtests`, `GET /backtests`, `GET /backtests/:id`).
- **Python Engine & Worker (P7.2)**:
  - `data/src/gemtrade_data/backtest/data.py` (`load_bars`, `load_benchmark`)
  - `data/src/gemtrade_data/backtest/signals.py` (`evaluate_signals`, `required_warmup_bars`)
  - `data/src/gemtrade_data/backtest/costs.py` (`ceil_bps`, `CostModel`, `DatedCostSchedule`)
  - `data/src/gemtrade_data/backtest/engine.py` (`run_backtest`, `CostProvider`, `BACKTEST_DISCLAIMER`)
  - `data/src/gemtrade_data/backtest/worker.py` (`Run`, `claim_next_run`, `process_run`, `run_worker`)
  - `data/src/gemtrade_data/cli.py` (`backtest-worker [--once]`), `infra/docker-compose.yml` (`backtest-worker` service in profile `batch`, `gold` volume).
- **Tests**:
  - `packages/contracts/src/backtest.test.ts`
  - `apps/api/src/backtest/routes.db.test.ts` (daily limit + VN day rollover, survivorship bias vs historical screen, truncation, cross-user 404, BR-107 derivative rejection)
  - `data/tests/test_gold_parquet.py`, `data/tests/test_config.py`, `data/tests/test_orchestration.py`
  - `data/tests/test_backtest_engine.py` (golden fee fixture parity, DuckDB scaling/warmup, alert evaluator parity, T+2, ceiling/floor blocks, lot 100, fees/tax, `maxPositions`, TP/SL/maxHold, last-day no-fill, `@pytest.mark.slow` 100 symbols × 2,500 sessions = 0.61 s < 10 s)
  - `data/tests/test_backtest_lookahead.py` (strict causality under future mutation, every trade fills at `open[t+1]`, random-walk no-oracle test)
  - `data/tests/test_backtest_worker.py` (`@pytest.mark.db`: concurrent `SKIP LOCKED` claim, success + result + notification, sanitized error + notification, timeout → `"timeout"`, 21→20 result retention)

## Key Gotchas

- **Pending exits persist (review fix 2026-12-07):** once an exit reason fires (signal, TP, SL, max hold) it stays pending until the sale fills. A sale blocked by T+2, the floor or a missing bar is retried at the next open, so a one-day exit condition such as `crosses_below` is not lost. Buys are not carried over: a blocked buy is retried only if the entry signal is still true. Test `test_exit_blocked_by_t_plus_2_is_kept_until_it_can_execute`.

- **S3/R2 non-atomic rename**: `_write_parquet` uses `.tmp` + `os.replace` for `LocalFileSystem`, and direct write for S3/R2.
- **DuckDB 2.0.1 API**: `fetchone()` was removed on `DuckDBPyRelation` and `.pl()` is not on `DuckDBPyConnection`; `load_bars` uses `con.execute(...).fetchall()` → `pl.DataFrame(..., orient="row")`.
- **Retention preserves `backtest_runs`**: Pruning beyond 20 deletes rows from `backtest_results` only, keeping `backtest_runs` intact so `POST /backtests` daily rate-limit counts (BR-105) remain accurate.
- **Timeout isolation**: `process_run` uses `ThreadPoolExecutor(max_workers=1)` with `future.result(timeout=120.0)` instead of `signal.SIGALRM` so it works safely in non-main threads and pytest without conflicting with `SIGTERM` handlers.
- **Deferred to `P7.3` (S10)**: Web UI for creating/viewing backtests and displaying `BACKTEST_DISCLAIMER` (`F-17` 🟡, `BR-106` 🟡).
