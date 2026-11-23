# Archive — Shipped & Superseded

The living as-built record for GemTrade. Each doc merges a feature's spec + plan(s) into one refined description of **what actually shipped**. Read this index at the start of every task, then open the doc(s) matching the domain. Code is the source of truth — grep-verify names before relying on a doc.

Workflow: idea → `docs/superpowers/specs/` (dated, local) → `docs/superpowers/plans/` (dated, local) → implement → consolidate into `archive/<domain>.md` before push (`archive-before-push` skill).

## Inventory

| Doc | Covers | Status |
|---|---|---|
| [`data-foundation.md`](data-foundation.md) | P0 data foundation: Compose (Postgres+Timescale, Valkey, dbmate), schema (instruments, calendar, job_runs, ohlcv_1d), Python `data/` workspace with DNSE LightSpeed (default) and SSI FastConnect (fallback) adapters, quality checks, append-only Parquet bronze, Postgres repo, job bookkeeping and the `gemtrade-data` CLI; CI for Python. | Shipped 2026-11-23 (PR #3) |
| [`history-and-indicators.md`](history-and-indicators.md) | P1 sprint 2: `packages/contracts` (Zod catalog, JSON Schema, pydantic generation, drift check), golden vectors, `packages/indicators-ts` and Python indicator streams, `indicators_daily` + `compute-indicators`, `ohlcv_1d_raw` / `adjustment_events` + `refresh-daily`, `packages/db` (Kysely) and `apps/api` (`/bars`, `/instruments`, problem+json, OpenAPI); decisions, rulings, deferred list. | Shipped 2026-11-23 (PR #4) |
| [`charts-and-orchestration.md`](charts-and-orchestration.md) | S3 P1.6/P1.8/P1.9: shared job entrypoints, Dagster assets + checks + `nightly_eod` schedule in Compose (profile `batch`), RAM spike numbers; `apps/web` symbol search and candle chart with 8 client-side indicators, Playwright E2E proving web RSI = `indicators_daily`. | Code complete on `feat/p1-s3`, PR to `main` (2026-11-24) |
| [`realtime-foundation.md`](realtime-foundation.md) | S3 P2.1/P2.2: Tick/SessionEvent/ClockEvent/WS v1 contracts, `MarketClock` (live/replay), Valkey `TickBus` (`md:ticks`, `sys:session`), Binance trade source, Parquet record and replay ×1/×10/×60, `md` CLI. DNSE stream spike (P2.0) still pending. | Code complete on `feat/p1-s3`, PR to `main` (2026-11-24) |

## Cross-references

- `data-foundation.md` builds on `docs/architecture.md` §5–§6 and `docs/technical-design.md` §3/§6; it implements architecture ADR-19 (DNSE history default, SSI fallback; vnstock dropped) and follows ADR-20 (laptop dev, VPS 8 GB from P8). P1 (history API, indicators, Dagster) consumes its tables and CLI.
- `history-and-indicators.md` builds on `data-foundation.md` (consumes `ohlcv_1d`, `job_runs`, the CLI and the DNSE adapter; amends its "adjusted prices stale until refetched" caveat via `refresh-daily`) and implements `docs/architecture.md` §5.5 and TD-01/TD-02/TD-03/TD-09. P2 and P7 consume `indicators_daily` (real units) and the `/api/v1` contract; S3 (Dagster, web) builds on both.
- `charts-and-orchestration.md` builds on `history-and-indicators.md` (wraps `refresh-daily` / `compute-indicators` as Dagster assets; the web consumes `/api/v1` and `@gemtrade/indicators-ts`) and `data-foundation.md` (instruments, calendar, Compose); implements TD-11 and F-03/F-04. P2.11 (S4) re-measures RAM with the realtime services.
- `realtime-foundation.md` implements `docs/architecture.md` §5.7 and TD-04; reuses the price-scaling rule from `history-and-indicators.md` (ADR-14). S4 (processor, WS gateway, DNSE ingestor) consumes its contracts, bus and replay.
