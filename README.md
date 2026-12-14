# GemTrade

GemTrade is a Vietnamese equities research and trading-signal platform. A Python data plane ingests market data (Vietnam exchanges) into a bronze/silver store and a Timescale-backed database; a TypeScript app plane serves it to users. This repo is at P0: the data foundation (instruments, trading calendar, daily OHLCV).

## Stack

- **Database**: Postgres 16 + TimescaleDB (migrations via dbmate)
- **Cache / queue**: Valkey
- **Data plane**: Python 3.12, managed with uv (`data/`)
- **App plane**: TypeScript, pnpm + turbo workspaces (`apps/`, `packages/`)
- **Historical source**: DNSE LightSpeed REST (default), SSI FastConnect Data as fallback (`HISTORICAL_SOURCE` env or `--source {dnse,ssi}`)

Details in `docs/architecture.md`.

## Layout

```
apps/                 # deployable apps (each with its own eslint.config.mjs)
  api/                # @gemtrade/api — Fastify 5 HTTP API (/api/v1/bars, /api/v1/instruments, OpenAPI)
  web/                # @gemtrade/web — React 19 + Vite: symbol search, candle chart, 8 indicators
packages/
  eslint-config/      # @gemtrade/eslint-config — base + react presets
  contracts/          # @gemtrade/contracts — Zod schemas (indicators, market API, Tick/WS) → JSON Schema + pydantic
  indicators-ts/      # @gemtrade/indicators-ts — 8 indicators, same numbers as Python
  db/                 # @gemtrade/db — Kysely client + generated schema types
data/                 # @gemtrade/data — Python (uv) data plane: adapters, bronze, jobs, `gemtrade-data` CLI
db/                   # dbmate migrations (db/migrations) + reference schema dump
infra/                # docker-compose (Postgres+Timescale, Valkey, dbmate, Dagster) and .env.example
scripts/              # one-shot setup scripts (linted via `pnpm lint:scripts`)
docs/superpowers/     # specs/ + plans/ (local working material) → archive/ (kept as-built record)
.claude/              # agent rules, hooks, skills, commands
```

## First-time setup

```bash
pnpm install   # also installs husky pre-commit (lint-staged)
cp infra/.env.example infra/.env   # fill in DNSE_API_KEY / DNSE_API_SECRET, and set NOTIFY_LINK_SECRET (>= 32 chars, required by API and worker notifier); add ALPACA_API_KEY / ALPACA_API_SECRET for US market data
pnpm db:up && pnpm db:migrate      # Postgres on :5433, Valkey on :6380
cd data && uv sync
```

Requires Docker, uv and pnpm. dbmate runs through Docker, no local install needed.

## Scripts

| Command | What |
|---|---|
| `pnpm dev` | Run all apps (turbo) |
| `pnpm lint` | ESLint all workspaces + scripts, zero warnings |
| `pnpm type-check` | `tsc --noEmit` per workspace |
| `pnpm test` | Unit tests per workspace |
| `pnpm build` | Production build |
| `pnpm --filter @gemtrade/web dev` | Web app on http://localhost:5173 (Vite proxies `/api` to `localhost:3001`; start the API with `pnpm --filter @gemtrade/api start` after `pnpm --filter @gemtrade/api build`) |
| `pnpm --filter @gemtrade/web test:e2e` | Playwright demo (not run in CI): starts API + Vite itself, needs `pnpm --filter @gemtrade/api build` first, the dev DB up with indicators computed, and `pnpm --filter @gemtrade/web exec playwright install chromium` once. Reads `DATABASE_URL` (default dev DB on 5433). Checks the legend RSI 14 of FPT's last bar equals `indicators_daily.rsi14`; `e2e/account.spec.ts` also needs Valkey + Mailpit up (`pnpm db:up`) and covers sign-up, email verification, sign-in, watchlist and sign-out; `e2e/realtime.spec.ts` verifies two-tab `/board?group=VN30` price convergence within 3 s, live 1m candle updates on `/symbol/FPT?tf=1m`, and two-tab watchlist sync within 2 s (BR-11) |
| `pnpm --filter @gemtrade/web test:e2e:trading` | Playwright trading E2E (`playwright.trading.config.ts`): starts isolated API (3006), Worker `matcher,eod` (8096), Vite (5176), Valkey db 13, replay `2030-01-07`; tests vi-VN price entry, live order fill with live P&L, T+2 sell block, hold then release on cancel, account reset/period history, order entry blocked offline, a stop-loss triggering once with its notification (`conditional.spec.ts`) and the event calendar with the "Danh mục" scope (`calendar.spec.ts`); needs `pnpm --filter @gemtrade/api --filter @gemtrade/worker build`, the dev DB migrated, Valkey and Mailpit up, and no other api/worker/processor subscribed on Valkey 6380 (pub/sub ignores the db; `beforeAll` fails naming any subscriber outside db 13); run by the CI `e2e` job |
| `pnpm --filter @gemtrade/web test:e2e:international` | Playwright international E2E (`playwright.international.config.ts`): isolated API (3008), Worker `matcher,eod` (8098), Vite (5177), Valkey db 13, replaying the past US session `2026-06-02` (the FX loop reads the wall clock); covers the sprint demo: USD→EUR exchange and back filling at the first `fx_rates` row after the order, a US limit buy that ignores a bar starting before the order, a market buy filled from an injected 15m bar, freshness badges, attribution and a board without US rows. Takes ~2 min (the worker's FX loop ticks every 60 s); same prerequisites as the trading E2E; run by the CI `e2e` job. `uv run gemtrade-data replay-us --fixture tests/fixtures/us_replay_session.json [--valkey-only]` writes a recorded session through the same Valkey bar streams, session summaries and freshness keys `ingest-us` uses (demo without Alpaca keys); it has no per-trade ticks, so a realtime symbol's quote moves once per replayed 1-minute bar, not with every IEX trade as in a live session |
| `pnpm --filter @gemtrade/web test:e2e:pwa` | PWA E2E (`playwright.pwa.config.ts`): builds the web and runs `vite preview` on 4177; checks the manifest and icons, that the service worker never answers `/api/*` from a cache offline (RF11), and the offline page for navigations; no API needed |
| `pnpm e2e:edge` | Production-like E2E through the local Caddy `edge` profile: builds api + web, starts `caddy` (compose project `gemtrade`, https://localhost:8443 only), then `playwright.edge.config.ts` starts the API on 3007 (`NODE_ENV=production`, `APP_ORIGIN=https://localhost:8443`, `TRUST_PROXY` = Docker ranges, Valkey db 13) and runs `edge.spec.ts` + `pwa.spec.ts` through the proxy: `Secure` session cookie, WS quote through Caddy, per-client-IP rate-limit buckets (RF12) and service worker on HTTPS. The test browser trusts only the certificate Caddy serves (SPKI pin), nothing is added to the OS store. `infra/Caddyfile` maps `X-Test-Client-IP` to `CF-Connecting-IP` for this test only. Stop with `docker compose -p gemtrade -f infra/docker-compose.yml --profile edge stop caddy` |
| `pnpm depcruise` | Check package dependency boundaries (no IO or `@gemtrade/db`/`trading-store` in `@gemtrade/trading-core`, no server packages in the web, no app→app imports, no cycles; type-only imports count) |
| `pnpm knip:check` | Fail on any new unused exports/files/dependencies beyond `knip-baseline.json`, and on stale baseline entries (refresh with `pnpm knip:baseline`) |
| `pnpm licenses:check` | Check production dependency licenses against `license-exceptions.json` (GPL/AGPL always denied) |
| `pnpm --filter @gemtrade/data test:perf` | Timing tests (`slow`), run alone and not with other suites |
| `pnpm test:scripts` | Unit tests of `scripts/` (license policy, knip baseline keys) |
| `pnpm --filter @gemtrade/trading-core mutation` | Run Stryker mutation testing on `packages/trading-core` (`break: 73`) |
| `pnpm db:up` | Start Postgres + Valkey (compose project `gemtrade`) |
| `pnpm db:migrate` | Apply dbmate migrations to the dev database |
| `pnpm db:test:prepare` | Create and migrate the `gemtrade_test` database used by db tests |
| `pnpm contracts:gen` | Regenerate JSON Schema, catalog copy and pydantic models from `packages/contracts` (needs `uv` on PATH) |
| `pnpm contracts:check` | `contracts:gen` then fail on any diff or untracked generated file (CI drift check; needs `uv`) |
| `pnpm golden:gen` | Regenerate the indicator golden fixtures from the Python reference |
| `pnpm db:codegen` | Regenerate `packages/db/src/schema.ts` with kysely-codegen (needs `DATABASE_URL`, e.g. the test DB) |
| `pnpm db:codegen:check` | `db:codegen` then fail on any diff (needs `DATABASE_URL`) |
| `pnpm batch:up` | Build and start Dagster webserver + daemon (profile `batch`, UI on 127.0.0.1:3070) |
| `pnpm db:down` | Stop the stack |
| `pnpm --filter @gemtrade/data test:db` | Python DB and Valkey integration tests (needs `db:up` + `db:test:prepare`; redis tests use Valkey db 15 via `TEST_VALKEY_URL`, skipped when Valkey is down — set `REQUIRE_VALKEY=1` to fail instead) |
| `pnpm --workspace-concurrency=1 --filter @gemtrade/db --filter @gemtrade/trading-store --filter @gemtrade/api --filter @gemtrade/worker test:db` | TS DB integration tests against `gemtrade_test` (`TEST_DATABASE_URL`; needs `db:up` + `db:test:prepare` + `pnpm build`). Run packages one at a time: they share the test DB and Valkey (api tests `FLUSHDB` db 15; worker tests use db 14) |

## HTTP API

`apps/api` serves market reads and `/api/v1/auth/*` (cookie `gt_session`) under `/api/v1`. Env: `DATABASE_URL` (required), `NOTIFY_LINK_SECRET` (required, ≥ 32 chars, HMAC key for notification unsubscribe links), `API_PORT` (default `3001`), `METRICS_HOST` (bind address for private Prometheus `/metrics` listener, default `127.0.0.1`; on Linux with containerized Prometheus scraping `host.docker.internal`, set to the Docker bridge IP and firewall ports `9464`/`9465`), `METRICS_PORT` (private Prometheus `/metrics` port, defaults: API `9464`, Worker `9465`; leave unset or assign distinct ports per process when running both on one host), `VALKEY_URL` (default `redis://localhost:6380/0`), `APP_ORIGIN` (default `http://localhost:5173`; every POST/PUT/PATCH/DELETE must send exactly this `Origin`, else 403 `ORIGIN_MISMATCH`), `SMTP_URL` (default `smtp://127.0.0.1:1025`, Mailpit UI on http://127.0.0.1:8025), `MAIL_FROM`, `NODE_ENV=production` adds `Secure` to the cookie, `TRUST_PROXY` (default `false`; otherwise a comma-separated list of the proxy IPs/CIDRs that connect to the API, e.g. Caddy; `true` is refused at startup. Only when the direct socket peer is in the list are `CF-Connecting-IP`, then `X-Forwarded-For`, believed; the WS per-IP guest limit, HTTP rate limiter, and login lockout all key on that IP. If Caddy also accepts traffic that bypasses Cloudflare, it must overwrite `CF-Connecting-IP`). `WS_ALLOW_MISSING_ORIGIN` (default `false`): `/ws` upgrades must send `Origin` equal to `APP_ORIGIN` or get 403 before the upgrade; `true` also admits clients that send no `Origin` and no session cookie (non-browser tools).

### Accounts (dev)

- `pnpm db:up` also starts Mailpit: SMTP on `127.0.0.1:1025`, inbox UI/API on http://127.0.0.1:8025. Verification and reset emails land there; nothing is sent to real addresses.
- Env (see `infra/.env.example`): `VALKEY_URL` (sessions, rate limits), `APP_ORIGIN` (must equal the web origin, `http://localhost:5173`, or writes get 403), `SMTP_URL`, `MAIL_FROM`.
- Sign up at `/register`, open the link from Mailpit, then sign in at `/login`. Watchlists are for verified users only.
- `pnpm --filter @gemtrade/web test:e2e` creates a throwaway `e2e+<timestamp>@example.test` account in the dev DB on each run and leaves it there.
- Purging of unverified or deleted accounts is not scheduled yet; remove stale dev rows by hand if needed.

```bash
pnpm --filter @gemtrade/api... build
DATABASE_URL='postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable' node apps/api/dist/server.js

curl -s 'localhost:3001/api/v1/bars?symbol=FPT&tf=1D&limit=3'   # tf: 1m | 5m | 15m | 1h | 1D | 1W | 1M, optional from/to, limit 1-5000
curl -s 'localhost:3001/api/v1/quotes?group=VN30'                # group: VN30 | HOSE | HNX | UPCOM | CW | FUT | watchlist:{id}, or symbols=FPT,VNM
curl -s 'localhost:3001/api/v1/session'                          # { phase, tradingDate, source, delayMs }
curl -s 'localhost:3001/api/v1/instruments/FPT'                  # instrument detail (+ cw or future block)
curl -s 'localhost:3001/api/v1/instruments?q=fp'                 # symbol prefix or name substring, limit 1-50
curl -s 'localhost:3001/api/v1/openapi.json'
```

Prices are integers; divide by `10^priceScale`. Errors are RFC 9457 `application/problem+json` with a stable `code`: `VALIDATION_FAILED` (400, or the 4xx status of another rejected request), `INSTRUMENT_NOT_FOUND` (404), `NOT_FOUND` (404, unknown route), `RATE_LIMITED` (429 with `Retry-After`), `INTERNAL` (500).

## Data CLI

Setup: `cp infra/.env.example infra/.env`, then fill in `DNSE_API_KEY` / `DNSE_API_SECRET` (the default source; the file is gitignored). For the SSI fallback, set `SSI_CONSUMER_ID` / `SSI_CONSUMER_SECRET` and either `HISTORICAL_SOURCE=ssi` or pass `--source ssi`. The CLI reads only the process environment, so run it through `uv run --env-file`. Run from `data/` after `pnpm db:up && pnpm db:migrate`.

```bash
cd data
uv run --env-file ../infra/.env gemtrade-data seed-instruments
uv run --env-file ../infra/.env gemtrade-data build-calendar --start 2015-01-01
uv run --env-file ../infra/.env gemtrade-data ingest-daily --start 2024-01-01 --symbols VNM,FPT
uv run --env-file ../infra/.env gemtrade-data --source ssi ingest-daily --start 2024-01-01 --symbols FPT
uv run --env-file ../infra/.env gemtrade-data refresh-daily [--symbols VNM,FPT]
uv run --env-file ../infra/.env gemtrade-data compute-indicators [--symbols VNM,FPT]
uv run --env-file ../infra/.env gemtrade-data seed-reference [--symbols FPT,41I1GC000] [--date 2026-11-25]
uv run --env-file ../infra/.env gemtrade-data sync-financials [--max-symbols 250] [--symbols FPT,VCB]
uv run --env-file ../infra/.env gemtrade-data build-screener
uv run --env-file ../infra/.env gemtrade-data export-gold
uv run --env-file ../infra/.env gemtrade-data news-fetch      # public RSS feeds in news_sources (F-29)
uv run --env-file ../infra/.env gemtrade-data news-purge      # delete news older than 90 days
uv run --env-file ../infra/.env gemtrade-data volume-profile [--date 2026-12-11]
uv run --env-file ../infra/.env gemtrade-data build-calendar --market us            # XNYS sessions with early closes (F-31); rerun monthly
uv run --env-file ../infra/.env gemtrade-data seed-international --market us         # data/seeds/us_universe.csv -> instruments + US_UNIVERSE / US_REALTIME
uv run --env-file ../infra/.env gemtrade-data sync-us-daily [--symbols AAPL.US]      # Yahoo daily bars, ^GSPC, splits and dividends, previous-session 15m back-fill
uv run --env-file ../infra/.env gemtrade-data international-nav [--date 2026-12-12] # USD NAV snapshot at 00:00 UTC
```

US market (F-31, S15): `seed-international --market us` loads the 517-stock S&P 500 ∪ Nasdaq-100 basket plus `GSPC.US` (30 symbols are the realtime basket) and needs `build-calendar --market us` first so orders and the poller know the session. `ingest-us [--us-realtime]` (Compose service `us-ingestor`, profile `realtime`; `pnpm realtime:up` does not list it, so start it with `docker compose -f infra/docker-compose.yml --profile realtime up -d --build us-ingestor`) polls Alpaca SIP 15-minute bars into `ohlcv_15m_delayed`, polls Yahoo FX into `fx_rates`, and, with `--us-realtime` and the keys, streams the 30 basket symbols from Alpaca IEX into `ohlcv_1m`. `ALPACA_API_KEY` / `ALPACA_API_SECRET` (in `infra/.env`, never committed) are the only new environment variables; without them US prices are not fetched and the poller logs a warning. Yahoo needs no key. `replay-us --fixture data/tests/fixtures/us_replay_session.json` replays a recorded US session into the same keys and tables (demo and E2E). Dagster (`batch` profile) runs `us_calendar_sync_schedule` (day 1 of the month, 01:00 UTC), and `us_daily_sync_schedule` (00:30 UTC; Yahoo daily bars, then that session's US corporate actions through the worker job `apply-us-corporate-actions`, then the international NAV). The Alpaca stream mapping, the real SIP delay and the IEX volume factor are not verified against a live session: the owner runs `uv --project data run pytest -m live data/tests/live/test_us_sources_live.py -s` on a US trading day (stop `us-ingestor` first, the free plan allows one stream connection) and fills the table in `docs/superpowers/notes/s15-international-spike.md`.


News: `news-fetch` reads the enabled rows of `news_sources` (seeded: Vietstock chứng khoán, VnExpress Kinh doanh) and needs no credentials. Dagster runs it every 15 minutes once `news_fetch_schedule` is turned on. The public pages `/`, `/news` and `/market` get SEO head tags only when the API runs with `WEB_INDEX_HTML` pointing at the built `apps/web/dist/index.html` behind Caddy (`pnpm e2e:edge`).

`--source` is a global option and goes BEFORE the subcommand.

Exit codes: 0 success, 1 failed (including every symbol failing or no instruments seeded), 2 partial.

`refresh-daily [--symbols] [--exchanges]` is the nightly command (replaces `ingest-daily --incremental`): it refetches a 10-day window, detects DNSE re-adjustments by exact `close` comparison (event in `adjustment_events`, full-history refetch of that symbol) and keeps the run date's raw bar in `ohlcv_1d_raw`. Before 15:30 VN the run date's bar is skipped: the run fetches and stores bars up to the previous day only, so the still-forming bar never reaches `ohlcv_1d`. Exit codes as above.

Nightly order: `refresh-daily` → `compute-indicators`. Running `compute-indicators` is required whenever `refresh-daily` reports adjusted symbols (the summary line `adjusted: ...` names them and tells you to run it), because their whole history changed.

`ingest-daily` also takes `--end`, `--exchanges` and `--incremental`. `--end` defaults to today, so a backfill run during trading hours should pass `--end` ≤ yesterday; otherwise it stores today's still-forming bar.

`seed-reference [--symbols] [--date]` fills `reference_prices` (ref/ceil/floor per symbol and trading date, scaled like ticks) from DNSE REST `/price/{symbol}/secdef` for every listed stock, ETF, CW and future without a row for the date (default VN today), futures and CW first. The endpoint takes one symbol per request and is limited to 1,000/h and 10,000/day per key, so a full run (~2,020 symbols) is paced across three hourly windows (it sleeps until the next hour when 90% of the window is spent) and takes about two hours; rows are committed as they arrive, a re-run fetches only what is missing. The REST values published around 20:00 already hold the next session's limits. The Dagster job `preopen_reference` runs it at 06:00 Mon-Fri, and `ingest` runs it for its own symbols at start (cheap once the morning run is done). The processor prefers these limits and falls back to yesterday's `ohlcv_1d.close` with the flat band (HOSE 7%, HNX 10%, UPCOM 15%, CW/futures 7%); CW and futures have no daily bars, so without a row they show `ref = 0`.

`compute-indicators` recomputes the default-parameter indicators for `indicators_daily` from `ohlcv_1d` (idempotent upsert, one commit per symbol, `job_runs` job `compute_indicators`, no source credentials needed). Full run on the dev DB: 1,540 symbols, 3,509,877 rows in about 3 min 47 s.

`sync-financials [--max-symbols 250] [--symbols FPT,VCB]` fetches annual and quarterly financial statements and company profiles from Vietcap (ADR-25, ≥ 10 s between calls, no Vietcap credentials needed) into `financial_items`, `financial_statements`, `company_profiles`, and `financial_fetch_state`, archiving verbatim JSON responses to bronze Parquet (`bronze/vietcap/financials/`). It commits per symbol, prioritizes never-fetched → failed → oldest symbols with `FOR UPDATE SKIP LOCKED`, skips empty symbols for 7 days, stops early with `partial` after 5 consecutive failures, and optionally cross-checks `issue_shares` against SSI `ListedShare` when `SSI_CONSUMER_ID` is set.

`build-screener` runs `dbt build --select +screener_snapshot+` (`data/dbt/`, ADR-26) in-process via `dbtRunner` to materialize `gold.screener_snapshot` (one row per listed/suspended stock or ETF) and append to `gold.screener_snapshot_history`, recording the run in `job_runs` (`screener_build`). Dagster schedules it at 20:30 VN Mon–Fri (`screener_build_schedule`). To inspect dbt model lineage locally, generate static docs into `data/dbt/target/` (gitignored):

```bash
cd data
uv run python -c "import os; from gemtrade_data.screener.dbt_runner import run_dbt; print(run_dbt(['docs', 'generate'], os.environ['DATABASE_URL']))"
```

`export-gold` exports `ohlcv_1d` (partitioned by year under `{GOLD_URI}/ohlcv_1d/year=YYYY/part.parquet`, keeping raw scaled integer prices + `price_scale`) and `{GOLD_URI}/instruments.parquet` for DuckDB backtests. `GOLD_URI` defaults to `file://./.gold` and shares `S3_*` settings for S3/R2 targets. Dagster runs it as the `gold_parquet` asset after `indicators_daily` in `nightly_eod`.

## Realtime market data (dev)

Valkey must be up (`pnpm db:up`); the CLI reads `VALKEY_URL` (default `redis://localhost:6380/0`). Run from `data/`.

```bash
uv run gemtrade-data md live --symbols BTCUSDT,ETHUSDT [--seconds 60]   # Binance trades -> md:ticks
uv run gemtrade-data md record --symbols BTCUSDT --minutes 10 --out .bronze/replay/binance-2026-11-23.parquet
uv run gemtrade-data md replay --file .bronze/replay/binance-2026-11-23.parquet --speed 10
```

`md replay --speed {1,10,60}` publishes the recorded ticks to the `md:ticks` stream. The wait between ticks is `(ts_next - ts_prev) / speed`, capped at 5 s wall time (compresses lunch/overnight gaps); pacing follows a wall-clock schedule so publish latency does not accumulate as drift (the 10-minute demo recording takes 60 s at x10); duplicate or backwards timestamps publish immediately and the replay clock never goes back. It publishes a `session` event (`CONT`, then `CLOSED`, which is also sent when the replay fails or is interrupted) and a `clock` event whenever the replayed second changes on `sys:session`. `--market` sets the session event market; the default is the symbol prefix (e.g. `BINANCE`), or `HOSE` when the symbols are bare VN instruments (a DNSE recording). An empty file or one missing a column exits 1 with the path and column named.

## Realtime pipeline (Compose)

Three long-running services share the Dagster image (it already installs the data package; no second Dockerfile) and live in profile `realtime`:

| Service | Command | Reads / writes |
|---|---|---|
| `ingestor` | `gemtrade-data ingest ...` | source(s) -> `md:ticks`, `sys:session`; `/replay` mounted read-only |
| `processor` | `gemtrade-data process --clock {live,replay}` | `md:ticks` -> `bar1m:*`, `md:bars:1m`, `quote:*`, Postgres |
| `archiver` | `gemtrade-data archive` | `md:ticks` -> Parquet under `/bronze/bronze/<source>/ticks/dt=.../` (volume `bronze`), acked after the file is on disk; SIGTERM flushes first (`stop_grace_period: 30s`) |

Copy `infra/.env.example` to `infra/.env` first (the services read it via `env_file`; Compose refuses to start without it), then:

```bash
pnpm realtime:up   # builds and starts ingestor + processor + archiver (live Binance BTCUSDT,ETHUSDT by default)
docker compose -f infra/docker-compose.yml --profile realtime stop ingestor processor archiver
```

**Operating procedure for laptop live trading days:** until the multi-day memory soak (F5) passes and services move to a VPS, restart the realtime services **before 08:30 VN** (ahead of the 08:45 derivatives ATO):

```bash
docker compose -f infra/docker-compose.yml --profile realtime restart ingestor processor archiver
```

Compose variables (shell or `infra/.env`; `.env.example` lists them):

- `REALTIME_INGEST_ARGS`: everything after `gemtrade-data ingest`. Default `--primary binance --standby none --symbols BTCUSDT,ETHUSDT --session always`. Primaries: `binance`, `replay`, `dnse`; standbys: `replay`, `rest_poll`, `none`.
- `REALTIME_PROCESSOR_CLOCK`: `live` (default) or `replay` (needed when the feed replays an old recording, so bars follow tick time).
- `REALTIME_REPLAY_DIR`: host directory mounted at `/replay` (default `data/.bronze/replay`).

Vietnamese market from DNSE (needs `DNSE_API_KEY` / `DNSE_API_SECRET` in `infra/.env`, and `seed-instruments` + `seed-derivatives` run so the symbols exist in `instruments`):

```bash
REALTIME_INGEST_ARGS="--primary dnse --standby rest_poll --symbols FPT,HPG,VCB,VN30F1M,VNINDEX,VN30 --session auto" \
pnpm realtime:up
```

Full market (HOSE + HNX + UPCoM) with standby polling and startup reference seeding bounded to HOSE (run `gemtrade-data universe` from `data/`; stdout is the comma-separated list, stderr prints `<n> symbols, <k> connections` and fails if total pairs exceed DNSE's 10 × 200 cap):

```bash
ALL_SYMS=$(cd data && uv run --env-file ../infra/.env gemtrade-data universe --exchanges HOSE,HNX,UPCOM)
HOSE_SYMS=$(cd data && uv run --env-file ../infra/.env gemtrade-data universe --exchanges HOSE)

REALTIME_INGEST_ARGS="--primary dnse --standby rest_poll --symbols ${ALL_SYMS} --standby-symbols ${HOSE_SYMS} --session auto" \
pnpm realtime:up
```

- `gemtrade-data universe [--exchanges HOSE,HNX,UPCOM]` queries listed instruments ordered by priority (indices → `41I1%` VN30 futures → HOSE → HNX → UPCoM, excluding CW and non-listed rows), prepends `VN30F1M,VN30F2M`, and checks `len(symbols) + len(SESSION_MARKETS) <= MAX_PAIRS_PER_CONNECTION * MAX_CONNECTIONS` (2,000 pairs).
- `--standby-symbols` (requires `--standby rest_poll`; must be a subset of `--symbols`) bounds both `rest_poll` polling and startup `seed_missing_references` to the priority subset (symbols outside it are skipped with a stderr notice, relying on the 06:00 `preopen_reference` job). During a failover to `rest_poll`, symbols outside `--standby-symbols` receive no new ticks until the `dnse` primary reconnects and backfills them. For a full live trial procedure, see `docs/agent-playbook/live-trial-all-exchanges.md`.

- `dnse` is the LightSpeed WebSocket (`tick_extra.G1` trades, `market_index.*` snapshots as index ticks, `session.{STO,STX,UPX,FIO}.G1` phases). Symbols are checked against `instruments` because the server accepts any name and then stays silent; `VN30F1M`/`VN30F2M` resolve to the front contracts via `continuous_futures` once at start (the ingestor prints `VN30F1M -> 41I1...`); **restart the ingestor after the monthly futures roll**, a running one keeps the old contract. Subscriptions are sharded at 200 (channel, symbol) pairs per connection, at most 10 connections per key. The source pings every 25 s, treats 60 s without any frame as a dead connection, reconnects with backoff (1 s doubling to 60 s), rolls over before the server's 8 h cap (waiting 1 s, longer if the server keeps expiring connections), and after every reconnect backfills missed trades from REST `/price/{symbol}/trades` (deduplicated by `(symbol, totalVolumeTraded)`, which is also the tick `seq`). A symbol DNSE REST rejects as invalid is dropped from backfill and from the next subscription. Each (re)connect also seeds the current phase per market from REST `/market/trading-session` (STO, STX, UPX, FIO), because the stream only pushes phase changes; futures (FIO) are market `DERIVATIVES`, which the processor uses for `kind = future`.
- `rest_poll` polls the same REST trade history and emits only new trades, only inside the session (HOSE policy), and refreshes phases from `/market/trading-session` at start and every 60 s in session. Both sources share one client-side quota per key: trades 10,000/h and 100,000/day, of which `rest_poll` may use 70% (the rest stays for the stream's backfill); trading-session 1,000/h. Interval `max(5 s, 0.514 s x symbols)` keeps one request per symbol per round inside that share (about 13 s for 25 symbols), so it suits a watchlist, not the whole market; `--poll-interval` may not go below it. Index symbols are ignored (no trades); a symbol DNSE rejects is dropped.
- The ingestor forwards session events from the active source and from live-market sources (`dnse`, `rest_poll`) even while they are standby, once per phase change per market, and drops an event older than the last one published for its market (a REST snapshot taken just before a pushed transition). A replay or Binance standby's phases are ignored. Ticks still come only from the active source.
- `--session auto` picks the HOSE session policy for `dnse`/`rest_poll`, so silence outside 09:00-11:30 / 13:00-14:45 on trading days is not a failover. `trading_calendar` is rebuilt after the close, so today's row is normally missing: a missing row means "weekday = trading day" (re-checked every 5 minutes, a holiday row still wins), and a live HOSE phase ATO/CONT/ATC counts as in session regardless.
- Liveness for failover is any data frame from the source: trades, index snapshots and session events reset the 30 s silence clock; the stream's ping/pong heartbeats do not (they only clear the disconnected flag, `FailoverController.on_heartbeat`). The always-subscribed `VNINDEX` snapshot keeps a primary in ATO/ATC (no trades for minutes) from handing over. `--standby replay` behind `--primary dnse` is refused unless `--allow-replay-standby` (dev demos only): on failover it would publish an old recording into the live market.
- Boundary dedupe for the DNSE-backed sources is a per-(symbol, trading date) high-water mark of the published `seq` (= `totalVolumeTraded`): a trade at or below it is dropped, so `rest_poll`'s 13-20 s lag cannot double count. The standby's last 120 s of ticks are held; on a switch the ones above the mark are published, so trades after `rest_poll`'s last round are not lost when control returns to `dnse`. `binance`/`replay` keep the `(sym, ts, px, vol)` 10 s window. The marks are written to Valkey `ingest:seq:{YYYY-MM-DD}` with the ticks; after a restart the ingestor loads them and the stream backfills its first connection from them (from 08:45 for symbols without one), so a mid-session restart leaves no gap.
- `sys:state` (hash) holds the current phase per market (`phase:{market}` = `{"phase","ts"}`) and the active source (`source`, `source_ts`), written in the same MULTI as each `sys:session` publish; the processor restores phases from it on start.
- `DNSE_STREAM_URL` overrides the stream endpoint (sandbox: `wss://ws-sb-openapi.dnse.com.vn/v1/stream?encoding=msgpack`).

Replay a recorded DNSE day: the archiver keeps every published tick under `{BRONZE_URI}/bronze/{src}/ticks/dt=YYYY-MM-DD/`; merge one day into a single time-ordered replay file (a trade archived twice, same `(sym, seq)`, is kept once):

```bash
cd data
BRONZE_URI=file://$PWD/.bronze uv run gemtrade-data md build-replay --src dnse --date 2026-11-25 --out .bronze/replay/dnse-2026-11-25.parquet
```

(`--bronze-dir` overrides the directory; the Compose archiver writes to the `bronze` volume, copy it out first.) `ingest --replay-market` sets the session market of replay sources; the default is `HOSE` for bare VN symbols, else the symbol prefix.

The `ohlcv_5m`/`ohlcv_15m`/`ohlcv_1h` refresh policies look back 30 days, so 1m bars written late (a replayed past day, a backfill, a processor outage) reach them within a minute. A replay or backfill of a day **older than 30 days** is not picked up: refresh its range by hand afterwards, one statement per call (it cannot run inside a transaction):

```sql
CALL refresh_continuous_aggregate('ohlcv_5m', '2026-09-01', '2026-09-02');  -- same for ohlcv_15m, ohlcv_1h
```

Replay a 10-minute recording at x10 through the whole pipeline:

```bash
REALTIME_INGEST_ARGS="--primary replay --replay-file /replay/binance-2026-11-23.parquet --replay-speed 10 --session always" \
REALTIME_PROCESSOR_CLOCK=replay pnpm realtime:up
```

The archiver flushes a Parquet file at 50,000 rows or 5 minutes, so its `XINFO GROUPS md:ticks` `pending` counts the buffered, not yet durable entries (up to ~50k); `lag` is the number to watch. Crypto bars are not written to `ohlcv_1m` by design; check `HGET quote:BINANCE:BTCUSDT json`, `bar1m:*` and `XLEN md:bars:1m`.

Measured on the dev stack (replay x10 of `binance-2026-11-23.parquet`, 91,913 ticks): `quote:BINANCE:BTCUSDT` priced within seconds; `md:bars:1m` filled (14 closed bars after ~2 minutes of wall time); first tick Parquet (~490 KB, 50k rows) after ~50 s; processor and archiver `lag` 0-1, processor `pending` 0-3. Steady state: ingestor ~15% CPU / 255 MiB, processor ~22% / 57 MiB, archiver ~14% / 160 MiB. The ingestor sustained about 500 ticks/s in this setup (x10 replay took about 3 minutes instead of 1). It now publishes in pipelined batches (flush at 500 ticks or after 5 ms); `test_ingestor_publishes_at_least_3000_ticks_per_second_to_valkey` measures ~38,000-40,000 ticks/s into local Valkey (4,300/s with one XADD per tick), well above the 1,482 trades/s ATC peak seen in the DNSE spike. A replay still paces itself with one `asyncio.sleep` per tick, so a fast replay remains bounded by that.

Failover check, live Binance primary with a replay standby:

```bash
REALTIME_INGEST_ARGS="--primary binance --standby replay --replay-file /replay/binance-2026-11-23.parquet --symbols BTCUSDT,ETHUSDT --session always" \
pnpm realtime:up
```

The ingestor's egress was cut with `docker run --rm --net container:gemtrade-ingestor-1 --cap-add NET_ADMIN alpine:3.20 sh -c 'apk add iptables && iptables -I OUTPUT 1 ! -o lo ! -d 172.16.0.0/12 -j DROP'` (Valkey and Postgres stay reachable inside the Compose network). The last Binance tick landed at 21:38:35.591 UTC and the controller logged `source switch binance -> replay (silence)` 30.4 s later (silence threshold 30 s, limit 45 s). `sys:session` is a Pub/Sub channel, not a stream, so use `SUBSCRIBE sys:session` to watch the `source_switch` event; the switch was confirmed from the ingestor log. Restart the ingestor to clear the iptables rules.

### Price board (dev)

Start the realtime replay at ×10, the API server (which also serves the `/ws?v=1` WebSocket gateway), and the Vite web app, then open `/board`:

```bash
pnpm db:up && pnpm db:migrate
REALTIME_INGEST_ARGS="--primary replay --replay-file /replay/dnse-2026-11-25.parquet --replay-speed 10 --replay-market HOSE --session always" \
REALTIME_PROCESSOR_CLOCK=replay pnpm realtime:up

pnpm --filter @gemtrade/api... build
DATABASE_URL='postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable' node apps/api/dist/server.js &
pnpm --filter @gemtrade/web dev
```

Open http://localhost:5173/board?group=VN30 (or `HOSE`, `HNX`, `UPCOM`, `FUT`, `CW`, or a signed-in user's watchlist tab) to watch the virtualized price board flash live updates, or http://localhost:5173/symbol/FPT?tf=1m to watch the forming 1-minute candle update in place. RAM and 400-row FPS measurements: `docs/superpowers/notes/p2-ram-remeasure.md`; the 20-tab load probe is `node apps/web/e2e/board-load-probe.mjs` (needs the API started with `TRUST_PROXY=127.0.0.1` behind `vite preview`).

## Dagster (nightly EOD)

`data/src/gemtrade_data/orchestration` wraps the same job entrypoints as the CLI (each asset still records its CLI job name in `job_runs`). Group `eod`: `instruments` → `ohlcv_1d` (refresh-daily) → `trading_calendar` (rebuilt from 1 Jan of the current year to today, VN time) and `indicators_daily`. Job `nightly_eod` runs on schedule `nightly_eod_schedule`, cron `0 16 * * 1-5` in `Asia/Ho_Chi_Minh`. A `partial` refresh still materializes (metadata `symbols_failed`, `adjusted`, `raw_captured`) and indicators still run; a `failed` run or an exception fails the asset and skips downstream. Asset checks (severity ERROR, report only, never delete data): `ohlc_valid` on `ohlcv_1d`, `no_bars_on_non_trading_days` on `trading_calendar`, `rows_match_ohlcv` on `indicators_daily`. No daily partitions: refresh-daily reconciles the whole market at run time; backfills stay on `ingest-daily`. Group `preopen`: asset `reference_prices` (seed-reference for the run date), job `preopen_reference`, schedule `preopen_reference_schedule` cron `0 6 * * 1-5` (the secdef quota needs about two hours for the whole market). Group `fundamentals`: asset `financial_statements` (`sync_financials`, default 250 symbols/night), job `financials_sync`, schedule `financials_sync_schedule` cron `0 19 * * *` in `Asia/Ho_Chi_Minh`.

```bash
cd data
DAGSTER_HOME=$(mktemp -d) uv run --env-file ../infra/.env dagster dev -p 3070   # UI on http://127.0.0.1:3070
DAGSTER_HOME=$(mktemp -d) uv run --env-file ../infra/.env dagster asset materialize \
  --select indicators_daily -m gemtrade_data.orchestration.definitions
```

### Dagster in Compose

```bash
pnpm batch:up   # builds infra/dagster/Dockerfile, starts dagster-webserver (http://127.0.0.1:3070) + dagster-daemon (profile `batch`)
```

Dagster stores runs, events and schedules in Postgres database `dagster` (user `gemtrade`), configured in `infra/dagster/dagster.yaml` from `DAGSTER_PG_*`. The webserver binds `127.0.0.1:3070` only. Both containers read `infra/.env` (DNSE credentials, never baked into the image) and override `DATABASE_URL` to `postgres:5432`; bronze files go to the `bronze` volume at `/bronze`.

The `dagster` database is created by `db/init/01-dagster-db.sql` only on a fresh Postgres volume. On an existing volume create it once by hand:

```bash
docker exec gemtrade-postgres-1 psql -U gemtrade -c 'CREATE DATABASE dagster OWNER gemtrade'
```

Turn the schedule on (UI, or `docker exec gemtrade-dagster-webserver-1 dagster schedule start nightly_eod_schedule -w /opt/dagster/home/workspace.yaml`) and launch a run with `docker exec gemtrade-dagster-webserver-1 dagster job launch -j nightly_eod -w /opt/dagster/home/workspace.yaml`. Stop with `docker compose -f infra/docker-compose.yml --profile batch stop dagster-webserver dagster-daemon`. RAM measurements: `docs/superpowers/notes/p1-ram-spike.md`.

## Monitoring & Backups (ops)

- **Private Prometheus `/metrics` listeners:** `apps/api` (default `127.0.0.1:9464`) and `apps/worker` (default `127.0.0.1:9465`) each bind an isolated `127.0.0.1:${METRICS_PORT}` metrics server; the public API port returns `404` on `/metrics`. Leave `METRICS_PORT` unset in `infra/.env` (or set distinct ports per process) when running both on one host.
- **Monitoring Compose profile (`monitoring`):** starts `prometheus` (`127.0.0.1:9090`), `grafana` (`127.0.0.1:3300`), and `uptime-kuma` (`127.0.0.1:3301`). Requires `GRAFANA_PG_PASSWORD` in `infra/.env` and a read-only Postgres role (`GRAFANA_PG_USER`, default `gemtrade_ro`) granted `SELECT` on `public` and `gold` schemas:

```bash
docker compose -f infra/docker-compose.yml --profile monitoring config > /dev/null
docker compose -f infra/docker-compose.yml --profile monitoring up -d
```

- **Postgres backup & restore drill (`scripts/ops/`):** `pg-backup.sh` dumps custom-format `.dump` files into `BACKUP_DIR` (`./backups` by default, gitignored) and prunes via `backup-retention.mjs` (keeps 7 daily + 4 Sunday weekly dumps). `restore-drill.sh` restores the newest dump into a throwaway `gemtrade-restore-drill` container (cleaned up via `trap`), verifies row counts across `instruments`, `ohlcv_1d`, `users`, `paper_accounts`, `orders`, and `seasons`, and prints measured RTO:

```bash
./scripts/ops/pg-backup.sh gemtrade-postgres-1 gemtrade
./scripts/ops/restore-drill.sh gemtrade-postgres-1 gemtrade

# Safe test-DB drill example:
BACKUP_DIR=/tmp/gemtrade-drill-backups ./scripts/ops/pg-backup.sh gemtrade-postgres-1 gemtrade_test
BACKUP_DIR=/tmp/gemtrade-drill-backups ./scripts/ops/restore-drill.sh gemtrade-postgres-1 gemtrade_test
```

**P0 done when** the live DNSE check (`docs/superpowers/notes/p0-dnse-source.md`, step 4) succeeds: `seed-instruments` then `build-calendar --start 2024-01-01` run end to end, with VNINDEX bars served via DNSE `type=INDEX`.
