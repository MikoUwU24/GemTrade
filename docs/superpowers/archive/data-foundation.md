# Data foundation — P0 (merged spec + plan)

**Status:** In progress on `feat/p0-foundation` (code complete, reviewed, live DNSE check, price-board check and 2012 backfill done 2026-11-23; ready to merge). Sprint S1, 2026-11-23 → 2026-12-06.
Verify against `data/src/gemtrade_data/`, `db/migrations/`, `infra/docker-compose.yml`, `.github/workflows/ci.yml` before relying on this doc.

## Drift since first write

- 2026-11-23 (live check): DNSE verified with a real key. Two fixes from it: an unknown symbol (HTTP 400 `invalid symbol`) now raises `SourceSymbolError` and fails only that symbol; the trading calendar is the union of bars from VNINDEX, VN30, HNXINDEX and four liquid stocks (FPT, VNM, SSI, ACB), because DNSE's index series have holes (VNINDEX misses 2024-08-12 and ~30 sessions in 2020-2021; VN30 and HNX start mid-2020). DNSE daily history is **adjusted for corporate actions** with no way to turn it off; stocks start 2012-03, VNINDEX 2000-07.
- 2026-11-23: DNSE LightSpeed REST became the **default** historical source; SSI FastConnect stays as a selectable fallback (`HISTORICAL_SOURCE` / `--source`). Reason: SSI requires a registered fixed IP and the planned Oracle VPS could not be registered. Hosting changed to laptop + Cloudflare Tunnel for dev/demo, VPS 8 GB from P8 (architecture ADR-19, ADR-20). `ingest-daily` now isolates any non-auth fetch error per symbol.

**Source files merged:** `docs/superpowers/plans/2026-11-20-p0-foundation.md` (local plan, 9 tasks), `docs/superpowers/plans/2026-11-23-p0-dnse-source.md` (local plan, 3 tasks), `docs/superpowers/plans/2026-11-20-gemtrade-roadmap.md` (P0 section). Spec: `docs/architecture.md` §5–§6, `docs/technical-design.md` §3 (TD-03, TD-04) and §6, `docs/business-spec.md` BR-20. Source facts: `docs/superpowers/notes/p0-dnse-source.md` (default) and `docs/superpowers/notes/p0-ssi-source.md` (fallback).

## Scope

Daily OHLCV for every Vietnamese stock, ETF and the four main indices, stored clean in Postgres/Timescale, with immutable raw copies in Parquet ("bronze"), runnable again safely with one CLI command. Schema already has room for covered warrants and VN30 futures (`cw_details`, `future_details`) but P0 loads none.

Out of scope (later phases): realtime, adjusted prices/corporate actions (P1), CW/futures catalogue (P2), Dagster (P1).

## Decisions locked

| Decision | Why |
|---|---|
| Historical source = **DNSE LightSpeed REST** by default, **SSI FastConnect Data** as fallback, behind one `HistoricalSource` protocol; chosen by `HISTORICAL_SOURCE` (default `dnse`) or `gemtrade-data --source {dnse,ssi} <command>` | `vnstock` was removed from PyPI. SSI needs a registered fixed IP; DNSE does not, and DNSE is already the realtime source. User decisions 2026-11-21 (SSI) and 2026-11-23 (DNSE default). |
| DNSE requests signed with HMAC-SHA256 over `(request-target)`, the date header and a fresh nonce; date header name configurable (`DNSE_DATE_HEADER`, default `Date`, spec says `X-Aux-Date`) | Docs, SDK and spec disagree on the header name; it is part of the signature. 400/401/other 4xx → `SourceAuthError` (fail fast, hint names keys, clock, header); 403 quota, 429, 5xx, network → `SourceUnavailable`. |
| DNSE stock/ETF prices arrive in thousands of VND → ×1000 (`PRICE_UNIT`) before `to_int_price`; index points ×1 then scale 2 | Spec example `ACB 23.8`. Live test asserts FPT close in 10,000–1,000,000 VND to catch a wrong unit. |
| DNSE OHLC: 365-day windows (VN midnight → 23:59:59), `resolution=1D`, follow `nextTime` only forward (≤ 20 requests/window), drop out-of-window bars, dedupe by VN trading date; a payload with no columns = no bars, partial columns = `ValueError` | `nextTime` semantics and per-request caps are undocumented; this never misaligns bars and never loops. |
| Prices are integers; `price_scale` stock/ETF/CW 0, futures 1, index 2 | No float rounding errors (ADR-14). SSI sends numbers as strings → `Decimal`, `ROUND_HALF_UP` (`adapters/prices.py`). |
| SSI dates `dd/mm/yyyy`, parsed without timezone | `05/03/2024` is 5 March; trading dates are Asia/Ho_Chi_Minh. |
| Compose project name `gemtrade`; host ports Postgres 5433, Valkey 6380 | The dev machine runs another stack named `infra` on 5432/6379; the default name would have hijacked it. |
| DB tests run only on `gemtrade_test` (`TEST_DATABASE_URL`) | `run_job` commits, so a shared DB would have made the test fixture's TRUNCATE wipe real data. Fixture refuses any other database name. |
| Bronze is append-only, one file per (run, symbol): `bronze/{source}/{dataset}/dt=<run date VN>/{run_id}-{symbol}.parquet` | Per-symbol commit/retry; exclusive create on local FS; partial file removed only if this call created it. Columns = union of keys across rows. |
| Quality checks run **before** upsert; errors dropped, warnings kept | Rules: `non_positive_price`, `ohlc_order`, `negative_volume`, `duplicate` (error); `non_trading_day`, `gap` (warn). `upsert_daily_bars` rejects duplicate keys outright. |
| Trading calendar = days on which any of VNINDEX, VN30, HNXINDEX, FPT, VNM, SSI, ACB has a bar | No manual holiday list; DNSE index series alone have holes. 2012-2025 gives 247-252 days per year. Refuses to write if all return nothing for a range with weekdays. |
| `ohlcv_1d` holds DNSE's **adjusted** prices | DNSE offers nothing else. Charts want adjusted anyway; raw history is not available from this source. After a corporate action, stored history for that symbol is stale until refetched (P1). |
| Unknown symbol (DNSE 400 `invalid symbol`) → `SourceSymbolError`, per-symbol failure | A stale or delisted symbol must not abort the nightly run. |
| Error classes: `SourceUnavailable` (network, 429, 5xx, quota → retried with backoff) vs `SourceAuthError` (other 4xx, bad keys, unregistered IP, bad signature → fail fast) | A wrong key, IP or clock must not cost ~2 h of retries. |
| Job outcome: per-symbol failures (retries exhausted, malformed payload, any non-auth fetch error) isolated → `partial` (exit 2); all symbols failed or nothing selected → `failed` (exit 1); success exit 0 | Nightly incremental runs and the 2015 backfill must not die on one bad symbol. |
| `db/schema.sql` is a reference dump only | Produced by pg_dump 17; migrations are the source of truth; never `dbmate load`. |

## Architecture / file map

- `infra/docker-compose.yml` — timescaledb 2.17.2-pg16, valkey 8.0, dbmate 2.28.0 (profile `tools`).
- `db/migrations/` — `instruments`, `cw_details`, `future_details`, `trading_calendar`, `job_runs`, `ohlcv_1d` (hypertable, 1-year chunks, compression after 180 days; upserts into compressed chunks verified).
- `db/checks/p0-inventory.sql` — read-only acceptance queries (counts, quality, calendar, job runs).
- `data/src/gemtrade_data/`
  - `config.py` — `Settings.from_env`; empty env values count as unset.
  - `adapters/` — `HistoricalSource` protocol; `dnse_client.py` (signing, error mapping) + `dnse_source.py` (instruments by market × group with paging, OHLC column arrays → per-bar records; index codes VNINDEX/VN30/HNX/UPCOM verified live); `SsiFcDataClient` (lazy token, one refresh on 401, short-page paging) + `SsiSource`; `windows.py` (shared 365-day windows); `registry.py` (`build_source` by `Settings.historical_source`); `prices.py`.
  - `quality.py`, `bronze.py`, `db/repo.py` (COPY merge above 1,000 rows), `db/job_runs.py` (`run_job`).
  - `jobs/calendar.py`, `jobs/ingest_daily.py`, `cli.py` (`seed-instruments`, `build-calendar`, `ingest-daily [--incremental]`).
- CI: `verify` job runs Python lint/type/unit via turbo; `data-db` job runs `pytest -m db` against a Timescale service.

## Key gotchas

- Run the CLI with `uv run --env-file ../infra/.env …` from `data/`; nothing else loads `infra/.env`.
- `pnpm test` skips `db` and `live` tests. DB tests: `pnpm db:up && pnpm db:test:prepare`, then `pnpm --filter @gemtrade/data test:db`.
- `live` tests need DNSE keys (`DNSE_API_KEY`/`DNSE_API_SECRET`) or SSI keys and never run in CI.
- `--source` is a top-level option: `gemtrade-data --source ssi ingest-daily …`, not after the subcommand.
- DNSE signatures fail if the system clock is off by more than ~1 minute.
- SSI rate limits are unpublished; `SOURCE_DELAY_SEC` defaults to 1.0.

## Demo items (all done 2026-11-23)

Live check done 2026-11-23 (results in `docs/superpowers/notes/p0-dnse-source.md`): 1,544 instruments, 718-day calendar, 687,721 bars from 2024 for 1,509 symbols, rerun leaves the count unchanged. Left:

1. ~~Compare FPT's last closes with a public price board~~ — done 2026-11-23: FPT 2026-11-20 O/H/L/C 45,600/46,000/44,650/45,000, volume 15,670,800 matches Investing.com and press reports exactly; closes 16–19/11 (49,400 · 48,500 · 46,950 · 45,700) match CafeF's history table.
2. ~~Overnight backfill~~ — done 2026-11-23 (job 18, 20.5 min, not overnight): `ingest-daily --start 2012-01-01` stored 3,508,535 bars for 1,539 symbols; 4 empty (CNA, EGL, TBW, UTT); YTC failed once and succeeded on rerun (job 19, 1,342 bars). Total `ohlcv_1d` 3,509,877 rows from 2012-01-03. Checks: 0 OHLC-order / non-positive / negative-volume violations, 0 bars on non-trading days, 247–252 trading days per full year 2012–2025.

## Deferred to P1 (from reviews)

DNSE adjusted prices: refetch a symbol's full history after a corporate action (or a weekly full refresh), since `--incremental` never rewrites old rows.

DNSE: 3xx not mapped explicitly, client never closed, untested instrument-paging fallbacks (no `total`, 50-page cap). SSI: fetch-path `SourceAuthError` triggered by any SSI message containing "invalid" (confirm real text in live check); misleading "unknown symbol" message with `--symbols` + `--exchanges`; unguarded `rollback()` in `run_job` on a broken connection; staging table not `pg_temp`-qualified; `build-calendar` default end = today before market close; httpx client never closed; repeated per-bar issues for duplicate bars; `_store_symbol` has 9 parameters; test gaps (real psycopg error mid-run, `is_compressed` assertion, unmigrated test DB skip).
