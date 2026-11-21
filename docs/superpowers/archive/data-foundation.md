# Data foundation — P0 (merged spec + plan)

**Status:** In progress on `feat/p0-foundation` (code complete, reviewed; live SSI check pending — see "Not done yet"). Sprint S1, 2026-11-23 → 2026-12-06.
Verify against `data/src/gemtrade_data/`, `db/migrations/`, `infra/docker-compose.yml`, `.github/workflows/ci.yml` before relying on this doc.

**Source files merged:** `docs/superpowers/plans/2026-11-20-p0-foundation.md` (local plan, 9 tasks), `docs/superpowers/plans/2026-11-20-gemtrade-roadmap.md` (P0 section). Spec: `docs/architecture.md` §5–§6, `docs/technical-design.md` §3 (TD-03, TD-04) and §6, `docs/business-spec.md` BR-20. Source facts: `docs/superpowers/notes/p0-ssi-source.md`.

## Scope

Daily OHLCV for every Vietnamese stock, ETF and the four main indices, stored clean in Postgres/Timescale, with immutable raw copies in Parquet ("bronze"), runnable again safely with one CLI command. Schema already has room for covered warrants and VN30 futures (`cw_details`, `future_details`) but P0 loads none.

Out of scope (later phases): realtime, adjusted prices/corporate actions (P1), CW/futures catalogue (P2), Dagster (P1).

## Decisions locked

| Decision | Why |
|---|---|
| Historical source = **SSI FastConnect Data** (official REST) | `vnstock` was removed from PyPI (gen 6 ships via its own licensed index). User decision 2026-11-21. Needs SSI account + ConsumerID/Secret + registered fixed IP. |
| Prices are integers; `price_scale` stock/ETF/CW 0, futures 1, index 2 | No float rounding errors (ADR-14). SSI sends numbers as strings → `Decimal`, `ROUND_HALF_UP` (`adapters/prices.py`). |
| SSI dates `dd/mm/yyyy`, parsed without timezone | `05/03/2024` is 5 March; trading dates are Asia/Ho_Chi_Minh. |
| Compose project name `gemtrade`; host ports Postgres 5433, Valkey 6380 | The dev machine runs another stack named `infra` on 5432/6379; the default name would have hijacked it. |
| DB tests run only on `gemtrade_test` (`TEST_DATABASE_URL`) | `run_job` commits, so a shared DB would have made the test fixture's TRUNCATE wipe real data. Fixture refuses any other database name. |
| Bronze is append-only, one file per (run, symbol): `bronze/{source}/{dataset}/dt=<run date VN>/{run_id}-{symbol}.parquet` | Per-symbol commit/retry; exclusive create on local FS; partial file removed only if this call created it. Columns = union of keys across rows. |
| Quality checks run **before** upsert; errors dropped, warnings kept | Rules: `non_positive_price`, `ohlc_order`, `negative_volume`, `duplicate` (error); `non_trading_day`, `gap` (warn). `upsert_daily_bars` rejects duplicate keys outright. |
| Trading calendar = days VNINDEX has a bar | No manual holiday list. Refuses to write if the index returns nothing for a range with weekdays. |
| Error classes: `SourceUnavailable` (network, 429, 5xx, quota → retried with backoff) vs `SourceAuthError` (other 4xx, bad keys, unregistered IP → fail fast) | A changed IP must not cost ~2 h of retries. |
| Job outcome: per-symbol failures isolated → `partial` (exit 2); all symbols failed or nothing selected → `failed` (exit 1); success exit 0 | Nightly incremental runs must not get stuck on one bad symbol. |
| `db/schema.sql` is a reference dump only | Produced by pg_dump 17; migrations are the source of truth; never `dbmate load`. |

## Architecture / file map

- `infra/docker-compose.yml` — timescaledb 2.17.2-pg16, valkey 8.0, dbmate 2.28.0 (profile `tools`).
- `db/migrations/` — `instruments`, `cw_details`, `future_details`, `trading_calendar`, `job_runs`, `ohlcv_1d` (hypertable, 1-year chunks, compression after 180 days; upserts into compressed chunks verified).
- `data/src/gemtrade_data/`
  - `config.py` — `Settings.from_env`; empty env values count as unset.
  - `adapters/` — `HistoricalSource` protocol, `SsiFcDataClient` (lazy token, one refresh on 401, short-page paging), `SsiSource` (365-day windows, internal ↔ SSI index codes), `prices.py`.
  - `quality.py`, `bronze.py`, `db/repo.py` (COPY merge above 1,000 rows), `db/job_runs.py` (`run_job`).
  - `jobs/calendar.py`, `jobs/ingest_daily.py`, `cli.py` (`seed-instruments`, `build-calendar`, `ingest-daily [--incremental]`).
- CI: `verify` job runs Python lint/type/unit via turbo; `data-db` job runs `pytest -m db` against a Timescale service.

## Key gotchas

- Run the CLI with `uv run --env-file ../infra/.env …` from `data/`; nothing else loads `infra/.env`.
- `pnpm test` skips `db` and `live` tests. DB tests: `pnpm db:up && pnpm db:test:prepare`, then `pnpm --filter @gemtrade/data test:db`.
- `live` tests need SSI keys and never run in CI.
- SSI rate limits are unpublished; `SOURCE_DELAY_SEC` defaults to 1.0.

## Not done yet (blocks calling P0 done)

1. Live SSI checklist in `docs/superpowers/notes/p0-ssi-source.md`, especially the **blocking** step: confirm `DailyOhlc` returns index bars for `VNIndex`; otherwise add an index path via `DailyIndex`.
2. Demo: ingest from 2024 (> 500k rows), rerun leaves the row count unchanged, FPT close matches the public board; overnight backfill from 2015.

## Deferred to P1 (from reviews)

Fetch-path `SourceAuthError` triggered by any SSI message containing "invalid" (confirm real text in live check); misleading "unknown symbol" message with `--symbols` + `--exchanges`; unguarded `rollback()` in `run_job` on a broken connection; staging table not `pg_temp`-qualified; `build-calendar` default end = today before market close; httpx client never closed; repeated per-bar issues for duplicate bars; `_store_symbol` has 9 parameters; test gaps (real psycopg error mid-run, `is_compressed` assertion, unmigrated test DB skip).
