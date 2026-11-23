# Charts and orchestration — S3 (merged plans P1d, P1e)

**Status:** Code complete and reviewed on `feat/p1-s3` (2026-11-24), PR to `main`. Covers P1.6, P1.8 and P1.9 (partial) of `docs/sprint-plan.md` (S3).
Verify against `data/src/gemtrade_data/{jobs/entrypoints.py,orchestration/}`, `infra/dagster/`, `infra/docker-compose.yml`, `apps/web/` before relying on this doc.

**Source files merged:** local plans `docs/superpowers/plans/2026-11-23-p1d-dagster.md`, `2026-11-23-p1e-web.md`; implementer reports, task reviews and the whole-branch review fix wave. RAM numbers: `docs/superpowers/notes/p1-ram-spike.md`. Builds on `data-foundation.md` and `history-and-indicators.md`.

## Scope

The nightly end-of-day pipeline as Dagster assets with data-quality checks, running in Compose; a RAM measurement of the stack; the first web page: symbol search and a candle chart with the 8 indicators.

Out of scope: corporate-action assets in the DAG (prices are source-adjusted, `refresh-daily` covers re-adjustments), realtime in the browser (P2), RAM under replay ×10 (P2.11).

## Decisions locked — Dagster (P1.6)

| Decision | Why |
|---|---|
| `jobs/entrypoints.py` holds the shared job functions (`seed_instruments`, `refresh_market`, `rebuild_calendar`, `compute_indicators`, `check_ohlcv_quality`, `indicator_row_gap`); `cli.py` and the Dagster assets both call them | One code path for CLI and orchestrator. `refresh_market` gained a kw-only `exchanges` for CLI parity. |
| Assets (group `eod`): `instruments` → `ohlcv_1d` (refresh-daily) → {`trading_calendar`, `indicators_daily`} — the last two are siblings. Each asset still records its CLI job name in `job_runs` | `trading_calendar` rebuilds from 1 Jan of the current year to today (VN time). |
| `partial` refresh materializes with metadata (`symbols_failed`, `adjusted`, `raw_captured`) and downstream runs; `failed` outcome raises `Failure` (detail in metadata) and skips downstream | A few failed symbols must not block indicators for the rest. |
| Checks (severity ERROR, report only, never delete): `ohlc_valid`, `no_bars_on_non_trading_days`, `rows_match_ohlcv` | TD-11 data quality. |
| Job `nightly_eod`, schedule cron `0 16 * * 1-5`, `Asia/Ho_Chi_Minh`; **no daily partitions** | refresh-daily reconciles the whole market at run time; backfills stay on `ingest-daily`. |
| `GemtradeResource` provides `connect`, `settings`, `source` and `now()` | Clock injection (TD-04) so tests pin time. |
| Compose profile `batch`: `dagster-webserver` (127.0.0.1:3070 only) + `dagster-daemon`, image `infra/dagster/Dockerfile`, storage in Postgres DB `dagster` (`db/init/01-dagster-db.sql` on fresh volumes). Secrets from `infra/.env` at runtime, never baked in | `pnpm batch:up`. |
| Root `.dockerignore` is an allow-list (`*` then `!data/...`, `!infra/dagster`) | A review found the build context included `infra/.env`. New Dockerfiles must add `!` lines. |

## Decisions locked — web (P1.8)

| Decision | Why |
|---|---|
| `apps/web`: React 19 + Vite, TanStack Router (`createAppRouter` factory) + TanStack Query, Tailwind v4 + shadcn/ui | Route `/symbol/$symbol` with search params `tf` and `ind`. |
| API client (`src/api/`) injected via context; `ApiError {status, code, detail}`; Query retries: none on 4xx, ≤2 on 5xx/network | DIP; "not found" is shown only for code `INSTRUMENT_NOT_FOUND`. A failed background refetch keeps the loaded chart. |
| Charting behind a `ChartSurface` interface (`src/chart/`), Lightweight Charts v5 implementation provided via context | Tests use a fake surface; the library can be swapped. |
| Indicators computed client-side with `@gemtrade/indicators-ts` over the fetched bars; warm-up bars fetched and hidden (`barsLimit`); `ind` param format parsed/serialized by `parseInd`/`formatInd`; max SMA lines capped | BR-24: web numbers equal `indicators_daily`. |
| Prices divided by `10^priceScale`, formatted with exactly `priceScale` decimals (`createPriceFormatter`) | `/bars` returns scaled ints. |
| Search: 200 ms debounce, limit 10, ARIA combobox; Enter picks active item, else exact match, else first result | Demo path "type FPT + Enter". |
| Playwright E2E (`apps/web/e2e`) local only: opens FPT, adds Bollinger 20/2 + RSI 14, asserts legend RSI equals `indicators_daily.rsi14` (30.94390210012844 on dev DB) | Needs DB + API; not in CI. Vitest excludes `e2e/**`. |
| ESLint ignores vendored shadcn `src/components/ui` | Generated third-party code; listed in `.claude/rules/90-carve-outs.md`. |

## RAM spike (P1.9, partial)

Full `nightly_eod` in Compose: refresh_daily 27 min, compute_indicators 3 min 47 s, SUCCESS, checks passed. Peaks: Postgres 1,538 MiB, Dagster ~1,200 MiB (webserver 451 + daemon 751), Valkey 12, API RSS 165 MB; sum ≈ 2.9 GB < 8 GB. Replay ×10 with processor/worker/ingestor not measured → P2.11 (S4).

## Deferred minors

- Dagster: pins without upper bound; image runs as root; Compose hard-codes the dev PG password; webserver peak is a single sample; `to_metadata_value` treats bool as int; no all-zero quality test.
- Web: bundle 678 kB (lazy-load the symbol route); `retry-policy.ts` untested and 429 never retried; legend date ISO not vi-VN; equal pane heights; combobox ARIA details (aria-controls when closed, empty-message inside listbox); e2e does not assert legend date, `reuseExistingServer` always true, `e2e/` not type-checked.

## Key gotchas

- Existing Postgres volume: create DB `dagster` by hand (README).
- `dagster dev` needs a `DAGSTER_HOME`; module is set in `data/pyproject.toml` `[tool.dagster]`.
- E2E needs `pnpm db:up`, a populated dev DB and the API; Playwright starts api + web itself.
