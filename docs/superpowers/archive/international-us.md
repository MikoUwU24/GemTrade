# International Markets: US Stocks, Wallets, Currency Exchange (merged spec + plan)

**Status:** Built on `feat/s15` (from `main` 7be518b), 2026-12-12 to 2026-12-14; local only, not pushed. `F-31` 🟡 (P9.0 and P9.1a–d done for the US; P9.2 Europe/Japan and P9.3 per-market competitions not started). The sprint demo (exchange USD → EUR and back, buy `AAPL.US`, a bar that starts before the order never fills, NAV in USD against the S&P 500) runs on a recorded US session replay. **Nothing here has been checked against a live Alpaca or Yahoo session** except the four Yahoo live tests the Task 21 implementer ran by accident; every row of the live-checks table stays "chưa kiểm" (see Known limitations). Verify names against `data/src/gemtrade_data/international/`, `packages/trading-core/src/international-*.ts`, `apps/api/src/trading/{international-account,fx-orders,fx-routes,place-order}.ts` and `apps/worker/src/{fx,matcher}/` before relying on this doc.

**Source files merged:**
- `docs/superpowers/specs/2026-12-12-s15-international-us-design.md` (rulings R1–R22, goals, error handling, tests)
- `docs/superpowers/plans/2026-12-12-s15-international-us.md` (Tasks 1–23, Parts A–D, RED proofs RF1–RF15)
- `docs/superpowers/notes/s15-international-spike.md` (P9.0 spike, raw probes in `s15-spike-raw/`, live-check table from Task 21)
- Business rules: `docs/business-spec.md` §18 (`F-31`, `BR-170…198`; `BR-199` is P9.3)
- Tasks 1–17 were implemented by Antigravity, Tasks 18–23 by Claude Code, all under subagent-driven development with a per-task review and a gate review at the end of Parts A, B and C. Final suite counts are Task 23's job (see `docs/sprint-plan.md` S15).

## Scope & Goal

1. **P9.1a, foundation (`BR-170…172`, `BR-177…179`):** the code base accepts symbols of another market without changing anything Vietnamese. `instruments.market`/`currency`, per-market `trading_calendar`, currency units in the ledger, `international` account kind, one `SYMBOL_MAX_LENGTH`, symbol suffix split on the last dot, every VN data job and VN API list filtered to `market = 'vn'` and proven by a "VN job ignores `AAPL.US`" test per job, done and green **before** the first US symbol was seeded.
2. **P9.1b, US data (`BR-173…176`):** 517 US stocks plus the `GSPC.US` index; a 30-symbol realtime basket from the Alpaca IEX WebSocket; everything else as 15-minute SIP bars from Alpaca REST; Yahoo for FX, the S&P 500, daily history, splits and dividends; freshness per symbol and a market-wide degraded mode.
3. **P9.1c, account, wallets, exchange, matching (`BR-180…193`):** one opt-in international account (USD, EUR, GBP, JPY wallets, 100,000 USD), currency exchange filled at the next rate update, LO and MKT orders on US symbols matched per `BR-182…187`, T+1 settlement, reset per `BR-193`.
4. **P9.1d, web, corporate actions, NAV (`BR-194…198`):** mixed watchlists, US symbol page and charts in exchange time, US splits and cash dividends, NAV in USD against the S&P 500.

Non-goals held: alerts, conditional orders, screener, backtest, seasons, foreign flows, fundamentals for US symbols (all reject with `INSTRUMENT_MARKET_UNSUPPORTED`); extended hours, short selling, margin, fractional shares, withholding tax; transfers between VN and international accounts; an admin page for baskets; public deployment.

## Decisions locked (R1–R22, final state)

| # | Ruling | Final state |
|---|---|---|
| R1 | One spec, one plan, one branch `feat/s15` from `main` after S14 merged; Parts A–D. | Followed. Gate reviews after Parts A (Tasks 1–6), B (7–10) and C (11–14); a fresh-context reviewer verified each. |
| R2 | Cut order if late: international dashboard, US splits/dividends, 1-minute charts. | **Nothing cut.** The NAV card is a block on `/dashboard` (`InternationalPerformanceSummary`), not a separate performance page. |
| R3 | `exchange_calendars` in the data plane, license-gated. | `exchange-calendars==4.13.3` (Apache-2.0, 29 days old at the 2026-12-13 gate; the spike had seen 4.13.4), with `pandas` 3.1.1, `toolz` 1.2.0, `pyluach` 2.3.0, `korean-lunar-calendar` 0.4.0, all OSV-clean; `numpy` added to `license-exceptions.json`. The license gate was proven RED by removing `Apache-2.0` from `scripts/license-policy.mjs`. |
| R4 | Full Alpaca IEX WebSocket adapter behind `--us-realtime` and the key. | Shipped (`international/alpaca_stream.py`, `AlpacaIexStream`). Starts only when the flag **and** both `ALPACA_API_KEY`/`ALPACA_API_SECRET` are present (`resolve_us_realtime_mode`); otherwise the 30 basket symbols are polled as delayed. Compose runs `ingest-us --us-realtime`. Field mapping is fixture-driven (`stream_*.jsonl`) and **unverified live**. |
| R5 | Delayed prices: Alpaca REST SIP 15Min, many symbols per request; Yahoo for FX, `^GSPC`, events, 5-year daily. | Shipped. `MAX_SYMBOLS_PER_REQUEST = 100`, pace 0.4 s, Yahoo pace 1 s. The poll fires at minute 1, 16, 31, 46 of each hour (`DELAYED_POLL_MINUTES`) and only stores bars whose end is at least 15 minutes old (RF6). Without the Alpaca key the delayed poll is skipped with a warning, so **US prices need the key** (R4 only removes the realtime stream). |
| R6 | Account opened by a button, no backfill. | Shipped (`OpenInternationalCard`, `POST /api/v1/trading/accounts/international`, `409 ACCOUNT_INTERNATIONAL_EXISTS` when one is active). |
| R7 | Baskets in `data/seeds/us_universe.csv`, loaded by `seed-international --market us`. | Shipped. Frozen 2026-12-12: 517 stocks (343 NYSE, 174 NASDAQ) plus `GSPC.US` (`INDEX`); 30 in `US_REALTIME`; 0 symbols under 1 USD; 1 Cboe-listed symbol excluded (exchange outside the `instruments_exchange_check`). Groups `US_UNIVERSE`, `US_REALTIME`. Editing = edit CSV, rerun. |
| R8 | New process `ingest-us` (Compose `us-ingestor`, profile `realtime`), outside `md:ticks` and the DNSE processor. | Shipped. VN ingestor/processor untouched; processor throughput vs `origin/main` at the Part B gate: +0.07 % (27,282 → 27,301 ticks/s), with 1,000 alerts −0.27 %. `ingest-us` runs delayed poll, FX poll, optional stream and the market-status loop. |
| R9 | Realtime bars into `ohlcv_1m`, `md:bars:1m`, WS `bar:`; trades into the quote and `q:`, ≤ 1 update/s. | Shipped (`COALESCE_INTERVAL_MS = 1000`). Writes `bar1m:{sym}`, `bar:{sym}:1m`, `quote:{sym}`, `q:{sym}`. On reconnect missing minutes are back-filled from REST `feed=iex` before the stream resumes. |
| R10 | Delayed 15-minute bars in `ohlcv_15m_delayed`, stream `md:bars:15m`; chart reads pick the table by price class. | Shipped (hypertable, 7-day chunks, compression after 30 days). Reads: 15m from the table, **1h** aggregated from it with `time_bucket`, 1D and above from `ohlcv_1d`. **Deviation:** `1m` **and `5m`** on a delayed symbol answer `422 INSTRUMENT_MARKET_UNSUPPORTED` (the spec only named 1m). `bar15:{sym}` is published and allowed by the WS channel pattern but the gateway and web do not consume it yet; the web reads delayed bars over REST. |
| R11 | Prices in cents (`price_scale = 2`), money in the wallet's minor unit. | Shipped; verified against the existing meaning of `instruments.price_scale` (decimal places) in Task 1. |
| R12 | Ledger: reuse `cash.*`/`sec.*` buckets with currency units; trigger instead of the `VND` CHECK; journal kinds `fx_hold`, `fx_fill`, `fx_release`. | Shipped as `ledger_assert_posting_unit()` keyed on account kind, `ledger_assert_posting_account_kind` extended, `ref_type` gains `fx_order`. **Final state differs from the spec on projections:** international wallets live in the new table `wallet_balances (account_id, currency, available, held)`, not `cash_balances` (Task 5); `trading-store/reconcile.ts` unions both. |
| R13 | `AccountPolicy` gains `international` and a cash unit; `internationalPolicy` holds the US rule set. | Shipped: `AccountPolicy` got generics (`TFees`, `TLimits`) so `internationalPolicy`/`internationalPolicyFor(currency)` use `UsFeeRuleParams` and `Pick<PriceLimits, "ref">`. `US` rule set: lot 1, `tickSizes [{minPrice 100, tick 1}]`, `minTradablePrice 100` (under 1.00 USD → `ORDER_PRICE_OUT_OF_BAND`), `settlementDays 1`, `mktHoldBps 500`, `mktSlippageBps 10`, `maxBarVolumeBps 1000`, `iexVolumeFactor 31`, `initialCashUsdCents 10,000,000`. `US_FEES` seeds zeros including `secFeeSellPerMillion: 0`: the owner enters the published SEC rate as a future-dated row. VN golden files unchanged (0 edits, RF3). |
| R14 | Matching as pure functions in `trading-core`. | Shipped (`international-matching.ts`): bar eligible only if `start ≥ placedAt`; LO at the limit; MKT at the eligible bar's open, buy `ceil_tick(open × 1.001)`, sell `floor_tick(open × 0.999)`; cap `floor(10 % × volume × factor)` with factor 31 for IEX bars and 1 for SIP; zero-volume bars never fill. The cap is **per order per bar** (as VN `BR-43`), not shared between users. US MKT orders do not use `fillMarketOrderNow`; they fill on the first eligible bar. |
| R15 | Freshness hash, degraded mode, back-fill. | Shipped as `fresh:{sym}` `{class, asOf}` (TTL 4 days), `fresh:fail:{sym}`, `market:us:last_ok`, `market:us:status` (`open`/`closed`/`degraded`). Two consecutive failed polls → `lost` (orders stop matching); no successful update for ≥ 30 min in session → `degraded` (`ORDER_MARKET_DEGRADED`). **Deviations:** freshness reaches the browser through REST (`/quotes`, watchlists, instrument detail, account detail), **not** as a WS `fresh:` field; `quote:{sym}` stays byte-identical to the VN `Quote`. A status change emits a `source_switch` (`alpaca` ↔ `degraded`) on `sys:session`/`sys:state`; **no notification row** is written. Back-fill: the next poll resumes from the last stored bar per symbol, and nightly `sync-us-daily` back-fills the previous session; pending orders expire at the day's close regardless. |
| R16 | `fx_orders`, FX loop, spread, expiry. | Shipped. `FX_SPREAD_BPS = 10`, `FX_EXPIRY_MINUTES = 60`, worker loop every `DEFAULT_FX_POLL_MS = 60,000`. `fx_orders.rate` stores the **spread-adjusted effective rate** (`numeric(18,8)`, integer arithmetic through `bigint`); locks are taken in the order `paper_accounts` → `fx_orders` → `wallet_balances`. Pairs `EURUSD`, `GBPUSD`, `USDJPY` from Yahoo 15-minute bars every 15 minutes. A fill with zero output expires with a warning and `fx_release`. |
| R17 | Order acceptance for US symbols. | Shipped in `place-order.ts`: market `us` only, regular session from `trading_calendar` (early close respected, RF5), LO/MKT only, buy of a symbol outside `US_UNIVERSE` → `ORDER_INSTRUMENT_OUT_OF_BASKET` (sell of a held position still accepted, RF13), `ORDER_MARKET_DEGRADED`, `ORDER_PRICE_LOST`, no auto-exchange (RF12). MKT buy holds `reference × 1.05` where reference is `latest_prices.close`; MKT without a positive `latest_prices.close` → `ORDER_PRICE_LOST`, LO may be placed without it unless the symbol is `lost`. |
| R18 | US splits and cash dividends from Yahoo events. | Shipped. `corporate_actions` accepts `source = 'yahoo'` and `kind = 'split'`; dividend payment date = ex-date + `CORPORATE_US.cashPaymentFallbackDays` (7). Applied inside the existing worker EOD job `apply-corporate-actions` (not a new job). **Final split rule (Task 18):** delta = `floor(E · n / d) − E` on the **entitled** pre-ex-date quantity `E`, fraction paid in cash at the previous close, cost basis priced per held and applied share and never negative; pending orders of the symbol are cancelled. A missing `CORPORATE_US` rule set (`MissingRuleSetError`) fails that action, not the run. |
| R19 | International NAV in USD against the S&P 500. | Shipped, **with the Task 19 ruling as final state:** the row dated `D` is a snapshot at `D 00:00 UTC` (FX with `ts ≤ D 00:00`, closes with date `< D`). The job writes one row per calendar day; the API pairs each row with the `GSPC.US` close of the same US session and keeps **one point per US session** for the chart, daily P&L and metrics. Benchmark `GSPC.US` lives in `ohlcv_1d`. |
| R20 | Web formatting and labels. | Shipped: `formatMoney` by currency, vi-VN decimal input, `FreshnessBadge`, exchange label `AAPL · NASDAQ`, `SourceAttribution` ("Dữ liệu: Alpaca (IEX/SIP), Yahoo Finance"), exchange-time chart axis for US symbols. Some chart call sites still default to `Asia/Ho_Chi_Minh` (see Deferred). |
| R21 | Tests never call Alpaca or Yahoo; live checks are owner-run. | Followed. Nine `live` tests in `data/tests/live/test_us_sources_live.py` (excluded by default, Alpaca ones skip without keys). The Task 21 implementer accidentally ran the four key-less Yahoo tests; they passed and are still recorded "chưa kiểm". Code never reads `infra/.env`. |
| R22 | One symbol-mapping module per plane. | Shipped: `data/.../international/symbols.py` and `splitMarketSymbol` in `packages/contracts/src/markets.ts`; `BRK.B.US` ↔ Alpaca `BRK.B` ↔ Yahoo `BRK-B`; the suffix is split on the last dot. |

Implementation rulings (cost if wrong in brackets):

- `SYMBOL_MAX_LENGTH` is 24 everywhere (was 20 in eight contract files) and `CHANNEL_PATTERN` allows `.` and `-`; `bar:{sym}:1m` keeps its suffix and delayed symbols use `bar15:{sym}` [publishers and subscribers must use the matching prefix].
- `quote:{sym}` and `q:{sym}` keep the VN `Quote` schema; freshness is read separately (`quoteWithFreshnessSchema` extends it for REST) [WS freshness would need an optional field later].
- `ledger_assert_posting_account_kind` message and `ref_type` were extended additively so `schema-s6.db.test.ts` still passes [none].
- `realtime/reference_prices.py:load_instruments` and `jobs/gold_parquet.py` filter `market = 'vn'` on purpose; US needs its own loaders [a US backtest export must not remove the filter].
- `applyFx` takes a named options object (`max-params`); FX routes unwrap `fxOrderCreateSchema.shape` so `from === to` is `422 FX_SAME_CURRENCY` rather than `400` [none].
- `POST /trading/accounts/international` is under `/trading`; account detail, orders and reset stay under `/accounts/:accountId/...` [the web calls both].
- `GET /instruments/:symbol/trading-info` supports US (`tradingInfoSchema.us`), and `GET /trading/fx-rates` feeds the exchange dialog's indicative rate [removing them only hurts international widgets].
- Worker settlement and stale-order expiry run on separate clocks for VN (`Asia/Ho_Chi_Minh`) and US (`America/New_York`) so the 17:00 UTC rollover of one does not touch the other; US orders also expire periodically and at the close with a grace window.
- US matching runs on two consumer groups: `md:bars:1m` group `matcher` (feed `iex`, realtime symbols) and `md:bars:15m` group `matcher15` (feed `sip`, delayed and fallback symbols), with dedicated blocking connections.
- E2E for the sprint demo is its own Playwright config (ports 5177/3008/8098/9466, Valkey db 13) replaying the past session `2026-06-02`, because the worker FX loop reads the wall clock [about 2 minutes per run, one more CI step].
- The FX list label for a filled exchange is "Đã khớp" (`FX_STATUS_LABELS`); the brief said "Đã thực hiện" [copy only].

## Architecture / File Map

```
Alpaca WS (IEX, 30 symbols) ─┐
Alpaca REST SIP 15Min ───────┼─ ingest-us ─┬─ ohlcv_1m, md:bars:1m, bar:{sym}:1m, bar1m:{sym}   (realtime)
Yahoo FX 15m ────────────────┘             ├─ ohlcv_15m_delayed, md:bars:15m, bar15:{sym}        (delayed)
                                           ├─ quote:{sym}, q:{sym}, latest_prices
                                           ├─ fresh:{sym}, fresh:fail:{sym}, market:us:{last_ok,status}
                                           └─ fx_rates
Dagster nightly: sync-us-daily 00:30 UTC → international-nav 00:45 UTC;  build-calendar --market us monthly
```

- **Data plane:** `data/src/gemtrade_data/international/` (`alpaca_client`, `alpaca_stream`, `delayed_poller`, `freshness`, `fx_poller`, `seed`, `symbols`, `us_bars_repo`, `us_ingest`, `us_replay`, `yahoo_client`), `jobs/{calendar_markets,us_daily,us_corporate_actions,international_nav}.py`, `orchestration/{assets,checks,definitions}.py` (group `international`: assets `trading_calendar_us`, `us_ohlcv_1d`, `international_portfolio_nav`; check `us_calendar_freshness`; schedules `us_calendar_sync_schedule` `0 1 1 * *` UTC, `us_daily_sync_schedule` `30 0 * * *` UTC, `international_nav_schedule` `45 0 * * *` UTC), `data/seeds/us_universe.csv`, `data/dbt/macros/vn_instruments.sql` (VN-only filter for the dbt models). CLI: `seed-international`, `ingest-us`, `replay-us`, `sync-us-daily`, `international-nav`, `build-calendar --market us`.
- **DB (`db/migrations/2027060700000{1..9}_*.sql`):** `instruments.market/currency`, `orders.market` NYSE/NASDAQ, `trading_calendar (market, date)` with `opens_at`/`closes_at`, `paper_accounts.kind` `international`, ledger unit trigger and `fx_*` journal kinds, `market_rule_sets` scopes `US`, `US_FEES`, `CORPORATE_US`, `ohlcv_15m_delayed`, `fx_rates`, `fx_orders` (plus `corporate_actions` source/kind widened), `wallet_balances`.
- **Contracts:** `markets.ts` (`MARKETS`, `CURRENCIES`, `WALLET_CURRENCIES`, `MARKET_TIME_ZONE`, `splitMarketSymbol`, `freshnessSchema`), `international.ts`, `fx.ts`; `market.ts` (`quoteWithFreshnessSchema`, `priceClassSchema`, group pattern accepts `US_UNIVERSE|US_REALTIME|NYSE|NASDAQ`, nine new problem codes), `trading.ts` (`internationalAccountDetailSchema`, `tradingInfoSchema.us`), `ws.ts` (`bar15:` channel).
- **trading-core:** `international-policy.ts`, `international-matching.ts`, `fx.ts`, `equity-postings.ts`, `time-zone.ts`, split cost cases in `split-cost-cases.json`. **trading-store:** `wallets.ts`, `fx-orders.ts`, `us-corporate-actions.ts`, `accounts.ts` (`openInternationalAccount`).
- **API:** `trading/{international-account,fx-orders,fx-routes,account-detail,place-order,market-phase,trading-info}.ts`, `market/{freshness,guards,quotes,queries}.ts`, `performance/international.ts`, watchlist freshness enrichment; VN-only features reject US with `422 INSTRUMENT_MARKET_UNSUPPORTED` via `assertVnInstrument`.
- **Worker:** `matcher/{apply-international-fill,persist-fill,us-freshness,expiry,bar-stream}.ts`, `fx/fx-loop.ts`, `eod/jobs.ts` (US corporate actions inside `apply-corporate-actions`).
- **Web:** `trading/international/{OpenInternationalCard,WalletsPanel,FxDialog,FxOrdersList,UsOrderForm,DegradedBanner}.tsx`, `international/{FreshnessBadge,SourceAttribution,exchange-label}`, `format/money.ts`, `trading/vi-number-input.ts`, symbol page and chart time zone, `pages/dashboard/widgets/InternationalPerformanceSummary.tsx`.
- Current-state details live in `docs/srs/01-overview.md`, `02-data-plane.md`, `03-realtime.md`, `04-api-and-contracts.md`, `05-accounts-watchlists.md`, `06-web.md`, `07-trading.md`.

## RED proofs (RF1–RF15)

Each was proven by mutating the code, watching the named test fail, and restoring (logs in the gitignored `.superpowers/sdd/s15/`).

| RF | Claim | Test that failed under mutation |
|---|---|---|
| RF1 | Every VN data job leaves `AAPL.US` alone | `data/tests/test_vn_market_isolation.py` (18 of 19 failed before the filters; removing one filter failed `test_alerts_daily_and_housekeeping_ignore_us_instruments`) |
| RF2 | `cash.available` unit follows the account kind | `packages/db/src/international.db.test.ts` (3 failed) |
| RF3 | VN policies byte-identical with the cash unit as a parameter | `packages/trading-core/src/{cash-unit,base-policy,rules.golden}.test.ts` (3 failed) |
| RF4 | `q:BRK.B.US`, `bar15:AAPL.US` pass the WS pattern | `packages/contracts/src/ws.test.ts` (6 failed) |
| RF5 | Early close 2026-11-27 closes 18:00 UTC | `data/tests/test_calendar_markets.py`; API `ORDER_SESSION_CLOSED` at 18:01 UTC |
| RF6 | A delayed bar is stored only once it is 15 minutes old; idempotent; resumes | `data/tests/test_delayed_poller.py` |
| RF7 | `lost` skips matching, degraded rejects orders | worker `matcher/international.db.test.ts`, API `international-account.db.test.ts` |
| RF8 | A bar starting before `placedAt` never fills | `trading-core` golden/property, worker `international.db.test.ts` |
| RF9 | MKT price rounds against the user | `international.golden.test.ts` |
| RF10 | Cap `floor(10 % × volume × factor)`, zero volume never fills | `international.golden.test.ts` |
| RF11 | FX fills at the first rate with `ts ≥ placedAt`, expires after 60 min, round trip loses two spreads | `apps/worker/src/fx/fx-loop.db.test.ts` |
| RF12 | No auto-exchange | `international-account.db.test.ts` |
| RF13 | Out-of-basket buy rejected, held sell accepted | `international-account.db.test.ts` |
| RF14 | T+1 follows the US calendar | worker `international.db.test.ts` |
| RF15 | US dividends and splits apply in the EOD job, idempotent, partial on failure | `apps/worker/src/eod/jobs.db.test.ts`, `packages/trading-store/src/us-corporate-actions.db.test.ts` |

## Numbers

Per-task counts from the execution ledger (Task 23 owns the final totals):

- Part A gate: lint/type-check 20/20, build 11/11, TS unit 227 files / 1,413 tests, Python 869, TS `test:db` 84 files / 647, Python `test:db` 316, `web test:e2e` 18, `test:e2e:trading` 8, 0 golden edits, 0 non-VN instruments in the dev DB.
- Part B gate: `data` 927 passed (`test`), 360 passed (`test:db`); VN processor throughput +0.07 % and −0.27 % with 1,000 alerts; 0 live network calls in tests.
- Part C gate: unit 100 files / 797, DB 88 files / 687, `trading-core` Stryker 80.97 % (floor 80.25 %).
- Task 18 (splits/dividends): `trading-core` 338, `trading-store` `test:db` 93, `worker` `test:db` 134, Stryker 81.31 %. Task 19 (NAV): data 75 focused, API performance 17, web dashboard 9. Task 20 (E2E): `test:e2e` 18, `test:e2e:trading` 8, `test:e2e:international` 1 (three green runs), `test_us_replay.py` 7. Task 21: nine live tests collected.
- Seed: 517 stocks, 30 realtime, 1 index. Calendar window: today − 30 days up to the library's last session; warning when fewer than 90 future days remain.

## Key Gotchas

- Alpaca keeps the dot (`BRK.B`), Yahoo uses a dash (`BRK-B`), ours is `BRK.B.US`; always go through `international/symbols.py` or `splitMarketSymbol`.
- `ohlcv_15m` is a continuous aggregate of `ohlcv_1m` and read-only; delayed bars go to `ohlcv_15m_delayed`.
- `price_scale = 2` for US: prices are cents, wallets are cents (USD, EUR), pence (GBP), yen (JPY). Never mix with VND integers.
- The US calendar needs a monthly run (the library knows one year ahead); the `us_calendar_freshness` check warns below 90 future days. Run `gemtrade-data build-calendar --market us` after a fresh database.
- The free Alpaca plan allows one stream connection: a second connection (such as the live stream test) gets error 406, so stop `us-ingestor` before running the `live` tests.
- `trading_calendar` is keyed `(market, date)`; any new query on it needs a `market` filter. The dbt models use the `vn_instruments` macro.
- International NAV rows are dated by UTC day and valued at 00:00 UTC; US session points, not calendar days, drive the chart.
- `docs/superpowers/specs/*` and `plans/*` are not committed; this doc replaces them.
- New migrations (`20270607000001…09`) are not applied to an existing dev DB: run `pnpm db:migrate`, then revert the `db/schema.sql` noise (CLAUDE.md).

## Known limitations / follow-ups

- **FX fills publish no realtime event.** The web FX list and the wallets panel refresh only on remount (or a manual reload). Product gap; add a `user:{id}` event from the worker FX loop.
- **Live checks "chưa kiểm".** The Alpaca stream field mapping (`stream_*.jsonl` fixtures), the real delay of SIP 15-minute bars, REST SIP with 100 symbols and pagination, the dotted-symbol round trip, the IEX factor (31, measured on one symbol and one day: AAPL 3.18 %) and Yahoo FX/`^GSPC` have not been run in a US session. Owner runs `uv --project data run pytest -m live data/tests/live/test_us_sources_live.py -s` on a US trading day and fills the table in `docs/superpowers/notes/s15-international-spike.md`.
- **Reverse-split shortfall is only logged.** If the entitled shares were sold or are still in `sec.pending`, the job debits what it can, pays the fractional cash, logs the shortfall (`usSplitShortfalls`) and does not claw back. A failed split re-cancels pending orders on every nightly retry.
- **API vs job NAV rounding.** The API floors FX conversion, falls back to `avg_cost` and assumes `price_scale 2`; the job rounds half-up, skips accounts with missing data and reads `price_scale`. Difference at most 1 cent. `fetchSp500Bars` loads the full `GSPC.US` history per request.
- **No source fallback.** If Alpaca blocks us, US stops taking orders (degraded) until a Yahoo fallback exists (S16 candidate, owner item).
- **No WS freshness push, no `bar15:` consumer** in the gateway or web; both are REST-polled.
- **SEC fee is 0** until the owner adds a future-dated `US_FEES` row; **no withholding tax** on dividends.
- **P9.2 (XETRA, LSE, Paris, TSE) and P9.3 (per-market competitions, `BR-199`) not started.** `BR-161` and the market-specific part of `BR-163` stay open; `BR-186` is TSE only.
- Owner items from the spec: rotate the Alpaca key that was pasted in chat on 2026-12-12 and update `infra/.env` yourself.

## Deferred (reviewer minors left open)

- Fix before merge: `data/tests/live/live_checks.py:75` `US_WINDOW_TEXT` says `21:35-02:55 VN`; the US session window 09:35–15:55 ET is 21:35–03:55 VN in winter and 20:35–02:55 VN in summer (the spike note is corrected in this commit; the Python constant is not, since this task is docs only).
- Data: missing `CORPORATE_US` rolls back that symbol's daily bars (`us_daily.py`); `_EnvAlpacaClient` builds a client per `bars()` call, resetting pacing across batches; `yahoo_client.py` percent-encodes `=`; `record_poll_ok` leaves `lost` on a symbol that recovers with no bars; the delayed poller continues remaining batches after a 429; `calendar_markets.py` has four `type: ignore` that a `Protocol` would remove.
- Contracts/API: `loadTradableInstrument` does not select `instruments.currency` (derived from `market`); frozen account answers `404` on `POST /fx-orders`; `apps/api/src/backtest/queries.ts` (`vnDayBounds`), `packages/notification-store/src/plan.ts`, `apps/api/src/market/foreign-queries.ts` still use VN-only `+07:00` math; web sends `benchmark=VNINDEX` for the international scope.
- Web: chart call sites `lightweight-surface.ts`, `compare.ts`, `Legend.tsx`, `fill-markers.ts`, `overlay-render.ts` rely on the default VN time zone for non-US paths; `OrderBook.tsx` uses a VN price cell placeholder for international rows; `UsEstimateBox` still shows an estimate for a `lost` symbol (submit is disabled); `FxDialog` placeholder stays `1.000,00` for JPY.
- Tests: the FX spec waits on the 60 s wall-clock loop (an `FX_POLL_MS` override would shorten it); `replay-us` quotes for 1m symbols go through the delayed bus, so the README wording "same quotes" overstates; live stream test ack loop is vacuous without `assert acks`; full `data` pytest was not clean under concurrent runs (shared `gemtrade_test` deadlocks), so Task 23 runs it alone; `test_alert_engine_perf` and `test_stream_scale` are timing-flaky.
