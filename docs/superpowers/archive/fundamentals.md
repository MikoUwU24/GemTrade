# Fundamentals — Vietcap Financial Statements Ingest (merged spec + plan)

**Status:** Shipped 2026-12-06 (PR #20, merge `906e0b6`; implemented 2026-12-05, S8 Plan F: `P6.1`, `ADR-25`, `BR-82` 🟡). Verify against `db/migrations/20270308000001_financial_statements.sql`, `data/src/gemtrade_data/adapters/vietcap_financials.py`, `data/src/gemtrade_data/fundamentals/normalize.py`, `data/src/gemtrade_data/jobs/financials_sync.py`, and `data/src/gemtrade_data/orchestration/{assets,definitions}.py` before relying on it.

**Source files merged:** `docs/superpowers/plans/2026-12-05-s8-financials.md`, `docs/superpowers/notes/p6-financials-sources.md`, ADR-25 in `docs/architecture.md`.

## Scope

- **Implements:** `P6.1` (financial statements ingest + `company_type` classification), `ADR-25`, foundation for `BR-81` and `BR-82` (`BR-82` remains `🟡` until `P6.2` screener computes and renders financial ratios with `"—"` for non-applicable items; `F-14` remains `⬜`).
- **Out of scope:** Derived ratios (`EPS TTM`, `BVPS`, `ROE`, `P/E`, `P/B`), `screener_snapshot` (`P6.2`), and web screener/profile UI (`F-14`, `F-03` fundamentals panel).

## Goal

Keep normalized annual and quarterly financial statements, company type (`normal` / `bank` / `insurance` / `securities`), and share count (`issue_shares`) for every listed Vietnamese stock (`kind = 'stock' AND status = 'listed'`) in Postgres, updated nightly within Vietcap's `Crawl-delay: 10` policy, with raw JSON responses preserved in append-only Parquet bronze and resumable per-symbol execution.

## Decisions locked

| # | Decision | Rationale | Cost if wrong / notes |
|---|---|---|---|
| Plan R1 | Pace ≥ `DEFAULT_MIN_INTERVAL_S = 10.0` s between any two Vietcap HTTP calls, including after failures; inject `clock` and `sleep`. | Respects Vietcap `robots.txt` `Crawl-delay: 10`; keeps unit tests instant without `sleep`. | Easily tunable via constructor parameter. |
| Plan R2 | Per-run budget `--max-symbols` (`DEFAULT_MAX_SYMBOLS = 250`, ~2.8 h/night); queue priority: never fetched (`status IS NULL`) → `failed` → oldest `fetched_at`; skip `empty` for `EMPTY_COOLDOWN_DAYS = 7` days and `failed` for `FAILED_COOLDOWN_HOURS = 24` hours. | Covers ~1,519 listed stocks in ~6 nights without overloading the source; 24 h failed cooldown prevents permanently missing symbols from starving healthy symbols. | Tune `--max-symbols` or cooldown if Vietcap rate-limits tighten. |
| Plan R3 | Commit per symbol in one transaction (`financial_statements`, `company_profiles`, `financial_fetch_state`); lock queue rows with `FOR UPDATE OF f SKIP LOCKED`. | One bad symbol or mid-run crash never rolls back completed symbols; concurrent runs (e.g. manual Dagster run + schedule) never fetch the same symbol twice. | 1 cheap indexed lock query per symbol vs 40 s HTTP pacing. |
| Plan R4 | Never delete existing statements on source error; classify HTTP 404 (`HTTP_NOT_FOUND`) and null/empty `data` envelopes as per-symbol `SourceSymbolError` (`status = 'failed'`, does NOT increment `consecutive_failures`); keep `SourceUnavailable` for network/403/429/5xx/non-JSON/`successful != true` and stop early with `partial` at `MAX_CONSECUTIVE_FAILURES = 5`. | Source is unofficial (ADR-25) and may block at any time, while a few permanently absent symbols (e.g. UPCoM 404s) must not stall nightly sync. | Manual re-run or next night's schedule retries failed symbols after 24 h. |
| Plan R5 | Store raw VND values as `numeric` without rounding; omit both `null` and `0` cells (`_is_nonzero_decimal` — **"ô không có = 0"**). | Preserves exact precision for downstream `P6.2` ratio calculations while cutting ~66% storage bloat from cross-template zero-filled Vietcap fields (`126,464` → `42,983` rows for 6 symbols). | Downstream queries treat missing `(symbol, period, statement, item_code)` as `0`. |
| Plan R6 | Classify `company_type` (`classify_company`) by counting non-zero, non-null fields with prefix `bsb` (`bank`), `bsi` (`insurance`), `bss` (`securities`) in the latest balance-sheet quarter; max prefix with count ≥ `CLASSIFICATION_MIN_NONZERO_FIELDS = 10` wins, else `normal`. | Avoids misclassifying `normal` stocks that have 1 stray `bsb`/`bss` field (measured on FPT vs VCB/BVH/SSI). | Re-classifiable from bronze without refetching. |
| Plan R7 | Store Vietcap `issueShare` in `company_profiles.issue_shares`; cross-check against SSI `ListedShare` only when `SSI_CONSUMER_ID` is set (`open_ssi_shares_lookup`), warning and recording `share_mismatches` when diff > `SHARE_MISMATCH_THRESHOLD = 0.01` (1%) without overwriting; log `"skipped"` when credentials absent. | Independent share-count sanity check without blocking runs when SSI credentials are absent. | Manual review if mismatch alerts appear. |
| Plan R8 | Only one live capture for test fixtures (`data/tests/fixtures/vietcap/`: FPT, VCB, BVH, SSI × 4 endpoints + `metrics.json`, `VCB_metrics.json`, `BVH_metrics.json`, `SSI_metrics.json`, trimmed to ≤ 3 years / ≤ 8 quarters); CI and unit/DB tests never call the network. | Deterministic, fast CI independent of unofficial upstream availability. | Re-capture fixture if Vietcap schema changes. |
| Plan R9 | No new dependencies; do not modify `instruments`. | Keeps footprint minimal and avoids schema churn. | None. |
| Impl R10 | `VietcapFinancials.metrics()` fetches all 4 company-type templates via `METRICS_ANCHOR_SYMBOLS = ("FPT", "VCB", "BVH", "SSI")` (paced ≥ 10 s apart, skipping `field = null` section headings, deduplicated by `(statement, item_code)`). `statement_rows` accepts optional keyword-only `known_codes: Collection[str] \| None = None` alongside `ITEM_CODE_PATTERN` (`^[a-z]+[0-9]+$`), maps `NOTE_ITEM_PREFIX = "no"` (`noc*`/`nob*`/`noi*`/`nos*`) → `note`, and emits a summary `logger.warning` whenever valid-pattern codes are excluded by `known_codes`. | Vietcap's `/financial-statement/metrics` is template-specific per company type (`FPT` alone returned only 345 `normal` items and dropped 31–67% of non-zero cells for banks, insurers, and securities firms); merging all 4 anchors yields 1,964 unique items and preserves sector-specific codes without silent drops (`lessons.md` C8). | Adds 30 s once per sync run (4 anchor calls vs 1). |
| Impl R11 | `financial_fetch_state.status` and `fetched_at` are nullable (`NULL` = never fetched, highest queue priority). | Allows `seed_fetch_state` to pre-insert rows for `FOR UPDATE OF f SKIP LOCKED` without faking `'failed'`/`'ok'` placeholders on crash. | One-line migration tweak if a downstream consumer assumes non-null `status`. |
| Impl R12 | `company_profiles.industry` uses `profile.sector_vn or profile.sector` (Vietnamese sector name with English fallback). | Matches Vietnamese UI conventions alongside `name_vi`. | 1-line change in `profile_row` if screener prefers ICB codes. |
| Impl R13 | `RawStatements` and `RawProfile` carry optional `raw_body: str = ""` populated with `response.text` in `VietcapFinancials`. | Lets `sync_financials` write verbatim JSON into bronze Parquet without altering `FinancialsSource` method signatures. | Negligible RAM (a few KB per symbol). |

## Architecture & file map

- **Schema (`db/migrations/20270308000001_financial_statements.sql`):** Creates `financial_items`, `financial_statements`, `company_profiles`, and `financial_fetch_state` (FK to `instruments`).
- **Adapter (`data/src/gemtrade_data/adapters/vietcap_financials.py`):** `FinancialsSource` protocol and `VietcapFinancials` implementation (`DEFAULT_BASE_URL`, `DEFAULT_MIN_INTERVAL_S = 10.0`, `METRICS_ANCHOR_SYMBOLS = ("FPT", "VCB", "BVH", "SSI")`, `HTTP_NOT_FOUND = 404`, `_wait_for_interval`, `_parse_period`, `_parse_metrics_section` skipping `field = null` section headers, `_parse_int` handling `InvalidOperation`). Raises `SourceSymbolError` on HTTP 404 or null/empty `data`, and `SourceUnavailable` on network/403/429/5xx/non-JSON/unsuccessful errors.
- **Normalization (`data/src/gemtrade_data/fundamentals/normalize.py`):** Pure functions `statement_rows`, `classify_company`, `profile_row`, `latest_period`. Omits zero cells (`_is_nonzero_decimal`, "ô không có = 0"), maps `NOTE_ITEM_PREFIX = "no"` (`noc*`/`nob*`/`noi*`/`nos*`) → `note`, filters to `^[a-z]+[0-9]+$` and `known_codes` (logging a summary `logger.warning` if any valid-pattern non-zero code is excluded), never mutates inputs.
- **Sync job & CLI (`data/src/gemtrade_data/jobs/financials_sync.py`, `data/src/gemtrade_data/cli.py`):** `seed_fetch_state`, `pick_symbols`, `sync_financials` (wrapped in `run_job`, `JOB_NAME = "sync_financials"`), `open_ssi_shares_lookup` (shared context manager closing `SsiFcDataClient` and warning if only one of `SSI_CONSUMER_ID`/`SSI_CONSUMER_SECRET` is set), CLI `gemtrade-data sync-financials [--max-symbols 250] [--symbols FPT,VCB]`. Writes bronze to `{BRONZE_URI}/bronze/vietcap/financials/dt=<YYYY-MM-DD>/<run_id>-<symbol>.parquet` (`endpoint`, `body`, `_ingested_at`).
- **Dagster (`data/src/gemtrade_data/orchestration/{assets,definitions}.py`):** Asset `financial_statements` in group `FUNDAMENTALS_GROUP = "fundamentals"`, job `financials_sync`, schedule `financials_sync_schedule` (`0 19 * * *` `Asia/Ho_Chi_Minh`). Distinct asset vs job names (`lessons.md` C9).
- **Tests:** `data/tests/test_vietcap_financials.py`, `data/tests/test_financials_normalize.py`, `data/tests/test_financials_sync.py` (`db` marker on `gemtrade_test`), `data/tests/test_orchestration.py`.

## Live small run evidence (2026-12-05)

Initial run: `uv run --env-file ../infra/.env.example gemtrade-data sync-financials --symbols FPT,VCB,BVH,SSI,SHS,ACV` against the dev DB (`localhost:5433/gemtrade`; `infra/.env` was not present in the worktree, so SSI cross-check was cleanly `"skipped"` per Ruling 7): `250.80 s` (`job_runs.id = 141`), `financial_items = 345`, `financial_statements = 48,246`, `company_profiles = 6`.

Post-fix refresh (after switching `metrics()` to multi-anchor `METRICS_ANCHOR_SYMBOLS = ("FPT", "VCB", "BVH", "SSI")`): ran `uv run --env-file ../infra/.env.example gemtrade-data sync-financials --symbols VCB,BVH,SSI,SHS`:

- **Runtime:** `198.96 s` (`3m 19s`, `job_runs.id = 142`), exit `0`, `0` failures, `110,382` rows upserted.
- **Row counts:** `financial_items = 1,964`, `financial_statements = 126,464` (`VCB`: 26,674 / 621 codes, `BVH`: 26,671 / 621 codes, `SSI`: 28,518 / 664 codes, `SHS`: 28,519 / 664 codes, `FPT`: 8,041 / 187 codes, `ACV`: 8,041 / 187 codes), `company_profiles = 6`, `financial_fetch_state = 1,519`.
- **Classifications (all `2026Q3`, `ok`):** `ACV` → `normal`, `BVH` → `insurance`, `FPT` → `normal`, `SHS` → `securities`, `SSI` → `securities`, `VCB` → `bank`.

Post-R4 refresh (2026-12-06, omitting `value == 0` cells — "ô không có = 0"): deleted `83,487` zero-value rows from `financial_statements` and re-ran `sync-financials --symbols FPT,VCB,BVH,SSI,SHS,ACV` (`4m 48s`, exit `0`, `0` failures):

- **Before → After `financial_statements`:** `126,464` (`83,487` zeros) → **`42,983`** (`0` zeros, ~66% reduction): `ACV` 8,041 → 4,965 · `BVH` 26,671 → 7,466 · `FPT` 8,041 → 5,953 · `SHS` 28,519 → 8,604 · `SSI` 28,518 → 10,628 · `VCB` 26,674 → 5,367.

## Key gotchas

- **No double `run_job` in Dagster:** `sync_financials` already calls `run_job` internally, so `financial_statements` calls it directly and shares `_raise_if_failed` with `run_recorded` instead of wrapping it in `run_recorded`.
- **Dagster boolean metadata:** Python `bool` is a subclass of `int`; `to_metadata_value` checks `isinstance(value, bool)` before `isinstance(value, int)` so `stopped_early: False` does not serialize as `IntMetadataValue`.
- **SSI client cleanup & auth errors:** `open_ssi_shares_lookup` closes `SsiFcDataClient` in `finally` and catches `SourceAuthError`/`SourceUnavailable` per symbol so SSI issues never abort Vietcap ingestion.
- **`db/schema.sql` noise:** Revert TimescaleDB chunk noise in `db/schema.sql` after `pnpm db:migrate`.
- **Live SSI cross-check not yet exercised:** Pending a run with real `SSI_CONSUMER_ID`/`SSI_CONSUMER_SECRET` in `infra/.env` (tested with fakes in `test_financials_sync.py`).

## Next / deferred

- **`P6.2` `screener_snapshot`:** Decide dbt vs SQL-in-Dagster; compute `EPS TTM`, `BVPS`, `ROE`, `P/E`, `P/B` from `financial_statements` per ADR-25 and BR-82; combine with `latest_prices` and `benchmark_daily`.
