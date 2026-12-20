# CLAUDE.md

Agent-specific notes for working in this repo. **Read `README.md` first** — it owns architecture, setup commands and env vars. This file carries only agent-relevant gotchas not in the README.

## Quick orientation

- **At task start**, read `docs/superpowers/archive/README.md` — the living as-built record (inventory + cross-refs). Open the domain doc(s) matching your task before designing; the code is source of truth, so grep-verify names before relying on a doc.
- Current state by module (routes, Valkey keys, thresholds, env vars, tables) → `docs/srs/README.md`; touch a module → update its srs file in the same PR.
- Lessons checklist from earlier sprints → `docs/agent-playbook/lessons.md` (read before Task 1; also the self-review checklist). Prompt templates for delegating to Antigravity → `docs/agent-playbook/antigravity-prompt-template.md`.
- Docs layer map and ID conventions → `docs/README.md`; F/BR status, enforcing code and tests → `docs/traceability.md` (cite F/BR/P ids in commits and archive docs).
- Stack: Postgres 16 + TimescaleDB, Valkey, Python 3.12/uv data plane (`data/`), TypeScript app plane (pnpm + turbo): `packages/contracts`, `packages/indicators-ts`, `packages/db` (Kysely), `apps/api` (Fastify), `apps/web` (React 19 + Vite, Lightweight Charts); Dagster for the nightly batch; realtime services (`ingestor`, `processor`, `archiver`, Compose profile `realtime`) over Valkey streams; Mailpit for dev email. See `docs/architecture.md`.
- Local setup → `README.md`.
- Type-check / lint / test / build: `pnpm type-check`, `pnpm lint`, `pnpm test`, `pnpm build` (turbo). `/ci-test` runs the whole CI flow locally and fixes failures.
- Quality gates: `pnpm depcruise`, `pnpm knip:check`, `pnpm licenses:check`, `pnpm test:scripts` (unit tests of the license policy and knip baseline), `pnpm --filter @gemtrade/trading-core mutation`, plus `gitleaks` in `.husky/pre-commit` (pre-commit blocks any secret leak).

## Code conventions

_TODO — add per-app conventions as they emerge (routing, data fetching, state, shared types location)._

- Shared TS types / validators / constants → `packages/contracts/` (Zod; generates JSON Schema + pydantic via `pnpm contracts:gen`).

## Operational gotchas

- `pnpm db:migrate` rewrites `db/schema.sql` with dev-DB chunk noise (timescaledb internal tables). Revert it; regenerate only from a freshly migrated empty DB.
- TS DB tests are `*.db.test.ts`, run by `test:db` per package (`@gemtrade/db`, `@gemtrade/api`) against `gemtrade_test`; plain `test` excludes them. Needs `pnpm db:up && pnpm db:test:prepare && pnpm build`.
- New migrations (`20261221*` accounts, `20261222*` `ohlcv_1m`/groups/`VN30F1M`, `20261223*` `reference_prices`) are not applied to an existing dev DB: run `pnpm db:migrate`.
- `seed-reference` needs ~2 h per full run (one DNSE request per symbol, 1,000/h quota); schedule it before the open, not at it.
- DNSE stream field mappings are unverified against a live session until the live rerun (see `docs/superpowers/archive/realtime-pipeline.md`).
- `contracts:gen` / `contracts:check` need `uv` on PATH; `db:codegen` needs `DATABASE_URL`.
- `indicators_daily` stores real price units (floats), not scaled ints. Do not apply `priceScale` to it.
- Nightly schedule: `refresh-daily` after 15:30 VN (before that it skips the run-date bar), then `compute-indicators`.
- SSI returns numbers as strings and dates as `dd/mm/yyyy` → always go through `to_int_price` / `parse_vn_date`.
- Local Postgres is on port 5433, Valkey on 6380, compose project name `gemtrade`. Another stack on the dev machine uses project `infra` and ports 5432/6379 — never `down`/`up` it.
- `db/schema.sql` is a reference dump (pg_dump 17). Migrations are the source of truth; never `dbmate load`.
- dbmate runs via Docker, no local install needed.
- `pnpm test` skips `db` and `live` tests. DB tests use the dedicated `gemtrade_test` database (`TEST_DATABASE_URL`) and never touch the dev DB: `pnpm db:up && pnpm db:test:prepare`, then `pnpm --filter @gemtrade/data test:db`.
- `live` tests call DNSE and SSI for real and need `DNSE_API_KEY` / `DNSE_API_SECRET` (and `SSI_CONSUMER_ID` / `SSI_CONSUMER_SECRET` for SSI) in `infra/.env`; never run them in CI.
- DNSE stock prices arrive in thousands of VND → convert via `PRICE_UNIT` in `adapters/dnse_source.py`.
- DNSE request signatures fail if the system clock is off by more than 1 minute (400/401); check the clock before suspecting the keys.
- Bronze file per (run, symbol) is `{run_id}-{symbol}.parquet`.
- US market (F-31, S15; read `docs/superpowers/archive/international-us.md`): symbols are `AAPL.US`, `BRK.B.US`; the suffix splits on the **last** dot. Alpaca keeps the dot (`BRK.B`), Yahoo uses a dash (`BRK-B`); always map through `data/src/gemtrade_data/international/symbols.py` or `splitMarketSymbol`.
- `ohlcv_15m` is a continuous aggregate of `ohlcv_1m` and read-only. Delayed US 15-minute bars go to the hypertable `ohlcv_15m_delayed` (stream `md:bars:15m`); `/bars` `1m`/`5m` on a delayed US symbol is `422`.
- The US calendar needs a monthly run: `gemtrade-data build-calendar --market us` (Dagster `us_calendar_sync_schedule`; the `us_calendar_freshness` check warns below 90 future days). US order acceptance, T+1 and the poller all read `trading_calendar` with `market = 'us'`.
- Every VN job and query on `instruments` or `trading_calendar` must filter `market = 'vn'` (`trading_calendar` is keyed `(market, date)`); add a "ignores `AAPL.US`" case to `data/tests/test_vn_market_isolation.py` for any new one.
- Prices are integer cents (`price_scale 2`) and international money is the wallet's minor unit (cents, pence, yen); international wallets project into `wallet_balances`, not `cash_balances`.
- US prices need `ALPACA_API_KEY` / `ALPACA_API_SECRET` (`infra/.env`); without them `ingest-us` skips the delayed poll. The free Alpaca plan allows one stream connection, so stop `us-ingestor` before running `-m live` tests. `pnpm realtime:up` does not start `us-ingestor`.
- New migrations `20270607000001…09` (market columns, ledger units, `ohlcv_15m_delayed`, `fx_*`, `wallet_balances`) are not applied to an existing dev DB: run `pnpm db:migrate`, then `gemtrade-data build-calendar --market us` and `seed-international --market us`.
- Alpaca stream field mapping, the real SIP delay and the IEX factor (31) are unverified live (`docs/superpowers/notes/s15-international-spike.md`, "chưa kiểm").
- Run the `data` pytest suite alone: concurrent runs deadlock on the shared `gemtrade_test` database.
- XETRA, LSE, Paris, TSE (F-31 P9.2, S16; read `docs/superpowers/archive/international-eu-jp.md`): symbols equal Yahoo symbols (`SAP.DE`, `VOD.L`, `MC.PA`, `7203.T`); market data comes from Yahoo 15-minute bars in one process `gemtrade-data ingest-intl` (Compose `intl-ingestor`, not started by `pnpm realtime:up`). Market facts live in `INTERNATIONAL_MARKETS` (`packages/contracts/src/markets.ts`, mirrored in `international/markets.py`); read currency, divisor, time zone and exchanges from it, and keep `market === "us"` only where US behaviour really differs (realtime IEX feed, `internationalPolicy`, `CORPORATE_US`, the S15 `marketStatus` field).
- LSE prices are hundredths of a penny and TSE prices tenths of a yen, while wallets hold pence and yen: every `quantity × price` that becomes money goes through `notionalMinorUnits` (TS) / `notional_minor_units` (Python) with the **symbol's** `priceDivisor` from `quoteUnitsOf` / `quote_units` (buys round up, sells and NAV down): `CPG.L`, `IHG.L` trade in USD and `MTLN.L` in EUR, so never read the LSE defaults for money. `positions.avg_cost` is wallet minor units per share.
- Migrations `20270619000001…04` (EU/JP markets, calendar lunch break, rule sets, `instruments.ftt`) are not applied to an existing dev DB: run `pnpm db:migrate` (revert `db/schema.sql`), then `gemtrade-data build-calendar --market {xetra,lse,paris,tse}` and `seed-international --market {xetra,lse,paris,tse}`.
- The TSE E2E has its own stack (`pnpm --filter @gemtrade/web test:e2e:international-tse`, ports 5178/3009/8099/9467): the replay clock only moves forward and Tokyo trades before New York on the same date, so it cannot share the US international config. It expects the `7203.T` close it seeds for 2026-06-01, so it fails on a dev DB holding real Yahoo bars: point `DATABASE_URL` at a freshly migrated scratch database. CI does not run it.
- Market pages and symbol overview (S17; read `docs/superpowers/archive/market-pages-symbol-overview.md`): an existing dev DB needs migrations `20270620000001…05` and then `seed-international` again for `us`, `xetra`, `lse`, `paris`, `tse`, because sectors (heatmap groups, peers) come from the basket CSVs. International news sources are enabled; `news-fetch` reads all eight.
- Overview responses are cached in Valkey (`mkt:ov:*`, `sym:ov:*`, 15 minutes, keyed by the latest bar): after changing a calculation or backfilling older data, delete those keys before judging the page.
- Community blog (read `docs/superpowers/archive/community-blog.md`): an existing dev DB needs migration `20270701000001`. Any new public read of `blog_posts` must go through `publishedFilter` in `apps/api/src/blog/queries.ts`, or it shows removed posts and posts of deleted accounts.
- Season markets (P9.3; read `docs/superpowers/archive/competition.md`): an existing dev DB needs migration `20270710000001`. Non-VN season accounts have one wallet and are valued by `season_nav`, not by `international_nav`; any new query over `kind = 'international'` accounts must decide on `purpose`.

## Working norms with this user

- Never push without explicit approval. Local commits / branches OK; the user pushes themselves after verifying.
- **Before any push / PR / merge of feature work**, invoke the `archive-before-push` skill: update the matching `docs/superpowers/archive/` doc + README to what actually shipped, commit as a `docs:` chunk, then push. Archive update is part of "done", not cleanup.

## Clean-code rules

Three vehicles, single source of truth per rule:

- **ESLint** (`packages/eslint-config`) — mechanical rules. Presets: `base`, `react`.
- **`.claude/rules/`** — always-on judgment rules. AGENTS.md references the index.
- **`.claude/skills/clean-code`** — on-demand depth + before/after examples + review checklist.

Sources: ryanmcdermott/clean-code-javascript, ipenywis/react-solid.

Carve-outs (documented in `.claude/rules/90-carve-outs.md`): Next.js route props, setup scripts, vendored/generated code (shadcn `components/ui`, contracts/db/python codegen output), and the `params` abbreviation config.

## Agent tooling in this repo

- `.claude/hooks/lint-changed-file.sh` (PostToolUse) — ESLints every file Claude writes/edits with `--max-warnings 0` and feeds failures back. Needs `jq` + `pnpm` on PATH.
- Skills: `clean-code`, `archive-before-push`, `figma-to-components`. Command: `/ci-test`.
- `skills-lock.json` — pinned third-party skills (obra/superpowers, stop-slop, webapp-testing, understand-anything).
