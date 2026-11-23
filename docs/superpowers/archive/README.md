# Archive — Shipped & Superseded

The living as-built record for GemTrade. Each doc merges a feature's spec + plan(s) into one refined description of **what actually shipped**. Read this index at the start of every task, then open the doc(s) matching the domain. Code is the source of truth — grep-verify names before relying on a doc.

Workflow: idea → `docs/superpowers/specs/` (dated, local) → `docs/superpowers/plans/` (dated, local) → implement → consolidate into `archive/<domain>.md` before push (`archive-before-push` skill).

## Inventory

| Doc | Covers | Status |
|---|---|---|
| [`data-foundation.md`](data-foundation.md) | P0 data foundation: Compose (Postgres+Timescale, Valkey, dbmate), schema (instruments, calendar, job_runs, ohlcv_1d), Python `data/` workspace with DNSE LightSpeed (default) and SSI FastConnect (fallback) adapters, quality checks, append-only Parquet bronze, Postgres repo, job bookkeeping and the `gemtrade-data` CLI; CI for Python. | Done on `feat/p0-foundation`, not yet merged (live check, price-board check and 2012 backfill done 2026-11-23) |

## Cross-references

- `data-foundation.md` builds on `docs/architecture.md` §5–§6 and `docs/technical-design.md` §3/§6; it implements architecture ADR-19 (DNSE history default, SSI fallback; vnstock dropped) and follows ADR-20 (laptop dev, VPS 8 GB from P8). P1 (history API, indicators, Dagster) consumes its tables and CLI.
