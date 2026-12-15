# History, indicators and API — P1 sprint 2 (merged plans P1a, P1b, P1c)

**Status:** Shipped 2026-11-23 (PR #4, merged to `main`). Covers P1.1–P1.5 and P1.7 of `docs/sprint-plan.md` (S2). Commits `201728b`..`384b026` (`git log --oneline 6a334e6..HEAD`).
Verify against `packages/contracts/`, `packages/indicators-ts/`, `packages/db/`, `apps/api/`, `data/src/gemtrade_data/{indicators,jobs,contracts}/`, `db/migrations/2026120700000*` before relying on this doc.

**Drift since first write:**
- **2026-12-15, `fix/s17-buffer` (BR-24):** `historyBars` (`packages/indicators-ts/src/warmup.ts`) and `history_bars` (`gemtrade_data/indicators/compute.py`) return the warm-up plus the bars a smoothed indicator's seed (EMA, Wilder RSI/ATR, MACD) takes to weigh below 1e-8; the shared fixture `packages/contracts/fixtures/history-bars/cases.json` pins both. The chart's `barsLimit` and the backtest's `required_warmup_bars` use them, so their values match `indicators_daily` to 1e-6 from the first shown or traded bar. `warmupBars` still decides which cells are hidden (BR-25).

**Source files merged:** local plans `docs/superpowers/plans/2026-11-23-p1a-indicators.md`, `2026-11-23-p1b-adjustments.md`, `2026-11-23-p1c-history-api.md`; implementer reports and the whole-branch review fix wave. Builds on `data-foundation.md`.

## Scope

Eight daily indicators (SMA, EMA, RSI, MACD, Bollinger, Stochastic, ATR, volume MA) that give the same numbers in TypeScript and Python, stored in `indicators_daily`; tracking of DNSE re-adjustments with raw-bar capture; a read-only HTTP API for candles and instrument search.

Out of scope (S3): Dagster (P1.6), `apps/web` charts (P1.8), RAM spike (P1.9).

## Decisions locked

| Decision | Why |
|---|---|
| Zod in `packages/contracts` is the single schema source: it emits `generated/indicator-catalog.json` and JSON Schema, a copy of the catalog goes into `data/`, and `datamodel-codegen` writes `data/.../contracts/_generated.py` (pydantic). `pnpm contracts:check` fails on diff or untracked output (CI step "Contracts drift") | TD-01; ranges and defaults cannot drift between UI, API and Python. Needs `uv` on PATH. |
| Parameter ranges come from one `ParameterSpec[]` per indicator; branches are `strictObject`; MACD requires fast < slow; periods must be integers | Spec gave only fast<slow≤100 and %K∈[5,50]; other ranges accepted as chosen (edit catalog + regen if wrong). |
| Golden vectors: a definitional Python reference (`indicators/reference.py`, tests only) generates 8 fixtures into `packages/contracts/fixtures/indicators` via `pnpm golden:gen`; both TS and Python streams must match | The reference is deliberately naive so it is an independent oracle. Synthetic candles from one LCG stream (3 draws per candle); fixtures are the contract. |
| `packages/indicators-ts`: `create*` incremental streams plus batch `computeIndicator`; `warmupBars`; population sd for Bollinger; EMA seeded by an SMA; flat series give RSI 50 and zero-width bands | Same semantics in Python `indicators/streams.py` + `compute.py`. 94 TS tests. |
| `indicators_daily` (hypertable, 1-year chunks, 16 columns) stores **real price units as double precision, not scaled integers** | The job divides `ohlcv_1d` by `10^price_scale` before computing. **P2 must not apply `priceScale` to these columns again.** Warm-up cells are NULL, masked per source indicator. |
| `compute-indicators`: recompute-all idempotent upsert, one commit per symbol, COPY path above a bulk threshold, job `compute_indicators`; no source credentials needed (CLI builds the source lazily) | Flat memory; finished symbols survive a later failure. |
| `ohlcv_1d_raw` (symbol, date, OHLCV ints, source, captured_at) and `adjustment_events` (symbol, detected_on, ref_date, old_close, new_close, `factor numeric(20,12)`, source) are plain tables | Low volume. Raw = the bar as DNSE first served it. |
| `refresh-daily` is the nightly command: refetch a 10-day window, compare stored vs fetched `close` **exactly** per date; any difference → one `adjustment_events` row and a full-history refetch (2012-01-01) of that symbol | DNSE offers only adjusted prices, no event feed. Exact compare because adjusted closes are deterministic ints. Symbols with no bars get the full history without comparison. |
| Before 15:30 VN the run date's bar is **skipped** (`fetch_end` = run date − 1); after 15:30 it is fetched and also copied to `ohlcv_1d_raw` | An intraday bar stored on D would differ from D's final close on D+1 and raise a bogus adjustment event. |
| Empty full-history refetch raises `FullRefetchError`; the symbol's transaction (event + bars) rolls back and the symbol is reported failed | Never record an event whose history reload did not happen. Covered by a DB test. |
| Nightly order: `refresh-daily` → `compute-indicators`. The `adjusted: ...` summary line says when recompute is required | Adjusted symbols changed their whole history. Not automated until Dagster (P1.6). |
| `packages/db`: Kysely with a per-pool `pg` type parser: `int8` → `number` (throws `RangeError` if not a safe integer), `date` (OID 1082) → `'YYYY-MM-DD'` string; `numeric` stays string; global `pg.types` untouched | TD-03; a JS `Date` for a `date` column shifted by timezone. Codegen: `--include-pattern 'public.*'` (else 49 timescaledb internal tables), `--type-mapping {"int8":"number","date":"string"}`. `db:codegen:check` is in CI. |
| `apps/api` (Fastify 5, `fastify-type-provider-zod`, `@fastify/swagger`), routes under `/api/v1`: `GET /bars?symbol&tf=1D\|1W\|1M&to=YYYY-MM-DD&limit` (1–5000), `GET /instruments?q&limit` (1–50), `GET /openapi.json` | Query/response schemas live in `packages/contracts/src/market.ts`. DB injected into `buildApp({ db })`. |
| `/bars` returns ascending bars; 1D = newest `limit` rows reversed; 1W/1M via `time_bucket` with `first(open)`/`last(close)`/max/min/sum; prices are ints, client divides by `10^priceScale`; known symbol without bars → 200 `bars: []`, unknown → 404 | Symbol is upper-cased first. |
| `/instruments` response is `{ instruments: [...] }`; listed instruments only; `symbol LIKE q%` OR `name ILIKE %q%`, wildcards escaped, exact symbol first | Object wrapper leaves room for pagination. |
| Errors are RFC 9457 `application/problem+json` with `code`: `VALIDATION_FAILED` (400, or any other 4xx from Fastify), `INSTRUMENT_NOT_FOUND` (404), `NOT_FOUND` (404 unknown route), `INTERNAL` (500, generic detail, logged) | Fixed in the final review: unknown routes and client errors used to become 500. |
| Shared ESLint preset change: `packages/eslint-config/base.mjs` sets unicorn `prevent-abbreviations` `replacements: { params: false }` | Route/props `params` is a framework term. Per `.claude/rules/90-carve-outs.md` this is documented here, not silent. |

## Live-run numbers (dev DB, 2026-11-23)

- `compute-indicators`: 1,540 symbols, 3,509,877 rows (= `ohlcv_1d` count), 3 min 47 s (job_runs success).
- TS vs DB cross-check on FPT (full 3,661-bar series, last 300 rows x 16 columns): 4,800 non-null cells, 0 mismatches at 1e-6 relative, no null disagreements.
- `refresh-daily` live run: 1,621 s, 868 raw rows captured, 0 adjustment events.
- Final verification: api 5, contracts 6, indicators-ts 94, data 270 unit tests; Python 322 (+52 `test:db`); TS `test:db` db 5 + api 17; lint, type-check, build, `contracts:check` clean.

## Deviations from the plans (rulings)

- `create*` indicator streams also reject non-integer periods (plan: only < 1).
- `_run` in the CLI builds the historical source lazily (plan built it eagerly and demanded DNSE keys for DB-only commands).
- Per-pool type parser instead of a global `setTypeParser`; `date` strings added after a review found a timezone shift.
- `store_symbol(sinks, request)` extracted from `ingest_daily` (public, behaviour unchanged) so `refresh_daily` reuses bronze, quality checks and upsert; `fetch_with_retry` made public.
- Pre-close skip of the run-date bar and the recompute hint in the summary were added by the whole-branch review (not in the plans).
- `db/schema.sql` regenerated from a freshly migrated empty database (not from dev) to avoid chunk noise; only the timescaledb compressed-hypertable internal table remains, as before.
- Adjusted-only prices: BR-21 and F-04 reworded, adjusted-price toggle references removed (docs commits `f0ccc02`, `85d3cf7`). Small wording fixes: architecture §3 Yahoo row, TD-03 (no self-computed adjustment factor), technical-design backtest row.
- P1b Task 5 / P1a accepted missing RED evidence for some tests; independent evidence is the live run and TS cross-check.

## Not done / deferred

- **BR-102 open question for P7:** backtest credits cash dividends, but prices are source-adjusted, so crediting dividends again double-counts. Marked in `docs/business-spec.md`; decide in P7 planning.
- S3 backlog: done in `charts-and-orchestration.md` (Dagster now runs `refresh-daily` → `compute-indicators` nightly).
- Still-open minors:
  - contracts: `files(__package__)` typing, catalog parsed at import, `SINGLE_OUTPUT` not frozen, `parse_indicator_params` single-case match.
  - golden/reference: wick scaling undocumented in `golden.py`; dead `is not None` filter in `ref_stochastic`; `toHlc` falls back to close when high/low are shorter.
  - Python streams: `warmup_bars` / `_period` do not reject period < 1; `int(nan/inf)` gives an unhelpful error; `h, l, c` params with `noqa E741`; "SMA period" error text for the stochastic smooth.
  - indicators job: tautological `test_scale_is_applied`; idempotency test checks count only; stale indicator rows are never deleted; no CLI test for `compute-indicators`; `to_outcome` always success.
  - adjustments: `insert_raw_bars` row by row; Decimal factor round-trip and factor value not asserted; inline SQL in `insert_adjustment_event`; no tests for per-symbol isolation / `SourceAuthError` in `refresh_daily`; naive `now` silently misread; CLI test uses the real clock; `_summarize_refresh` tested through its private name.
  - API/db: problem content-type carries `; charset=utf-8`; no test for a partial 1W bucket at `to`; `compress_chunk` in test compresses all old chunks; test cleanup skips `cw_details`/`future_details`; `to as string` cast; `date[]` (OID 1182) not parsed; non-validation 4xx are labelled `VALIDATION_FAILED`.
  - `ingest-daily --end` defaults to today and can store an intraday bar (README warns; pass `--end` ≤ yesterday).
- Not automated: running `compute-indicators` after adjustments (human or Dagster).

## Key gotchas

- `pnpm db:migrate` rewrites `db/schema.sql` with dev chunk tables; revert it.
- TS DB tests are `*.db.test.ts` behind `test:db`, need `gemtrade_test` and a prior `pnpm build`.
- Kysely types: `numeric` is `string`, `timestamptz` is `Date`, `date` is `string`, `int8` is `number`.
- `indicators_daily` is in real units (see decisions); `/bars` is in scaled ints.
