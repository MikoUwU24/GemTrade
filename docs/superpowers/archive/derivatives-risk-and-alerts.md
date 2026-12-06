# Derivatives Risk, MTM, Expiry, E2E CI, Live Follow-ups & Alerts — S7 (merged spec + plan)

**Status:** Shipped; verified locally on `feat/p4-s7` → `feat/p5-s7` → `feat/sprint_7` (2026-12-02, P5 review fixes `a83f009`, `dacbe73`; merged to `main` in PRs #13–#15, CI green on `fb2d05e`) — Section P4 (Tasks 1–7), Task E, Task F, and Section P5 (Tasks 1–7) are all implemented and locally verified. Verify against `packages/contracts/`, `packages/notification-store/`, `packages/trading-core/`, `packages/trading-store/`, `apps/api/src/notifications/`, `apps/api/src/alerts/`, `apps/worker/src/risk/`, `apps/worker/src/eod/`, `apps/web/src/trading/`, `apps/web/e2e/`, `data/src/gemtrade_data/`, `db/migrations/`, and `.github/workflows/ci.yml` before relying on it.

## Drift since first write

- **2026-12-02 — P5 whole-branch review fixes on `feat/sprint_7` (`a83f009`, `dacbe73`, `7d5b888`):**
  - `PgAlertStore.record_firing` runs `UPDATE alerts … WHERE id = %s AND status = 'active' RETURNING id` **first** and returns `FiringOutcome` (`recorded` / `duplicate` / `inactive`). Before, a pause the processor had not seen yet was overwritten with `fired`, and a deleted alert raised a `ForeignKeyViolation` that stopped the processor. `AlertEngine.commit_firing` drops an `inactive` alert from memory (`BR-63`, `BR-65`).
  - Tick-price alerts are **level** conditions (`BR-61`: "giá ≥ X đánh giá theo từng tick"). `on_tick` checks every threshold the current price satisfies; it no longer checks only the thresholds crossed since the previous tick. Before, a new alert already past X stayed silent on symbols that had other tick alerts, `once_per_day` never fired again while the price stayed past X, and a crossing during cooldown was lost. `_last_tick_price` is gone.
  - `AlertEngine.resync()` (every `alerts_resync_s = 60` s, compared by `updated_at`) heals a missed `alerts:changed` message. The API publish has a 1 s timeout and no retry. `apply_change` reads the row before removing the old entry, and an unchanged alert is refreshed in place (`_upsert`) so its symbol's warmed `IndicatorBank` survives.
  - A Postgres error no longer stops quotes and bars. A `psycopg.Error` from `commit_firing` keeps the firing in `proc:alerts:pending` (written in the same MULTI as the XACK) and retries it after `alerts_retry_s = 5` s. `alert_events` dedupes retries. A failed `AlertEngine.load()` at start is logged and retried. This replaces the old "DB error leaves the batch unacked" design, which crashed the processor and then failed again in `load()` at every restart.
  - A replay rewind calls `AlertEngine.reset_symbol` so 1m bar alerts keep firing after a looped replay.
  - `run_alert_housekeeping` expires `active` **and** `paused` alerts past `expires_at` (`BR-64`).
  - `_bars_limit_for` never drops below `warmup + 2` bars, so a 1D `crosses_*` on `ema(200)` (warmup 600 = `MAX_DAILY_BARS`) can fire.
  - `ALERTS_CHANGED_CHANNEL`, `ALERT_CHANGE_OPS` and `alertChangeEventSchema` moved to `packages/contracts`. `contracts:gen` emits the pydantic models `AlertChangeEvent` / `AlertChangeOp` and `channels.json`, which `gemtrade_data.contracts` reads for the data plane.

**Drift since first write:**
- **2026-12-03 (`fix/alert-perf-test`):** `test_alert_engine_perf.py` (AT-S7-06 evidence) was flaky on CI (22% to 66% on 5 failed attempts): p95 of about 99 batches is the 5th slowest sample and `turbo test` ran it beside the other suites. `slow` tests are now out of `pnpm test` and run alone as `pnpm --filter @gemtrade/data test:perf` (own CI step); p95 is taken over the per-batch minimum of 10 interleaved rounds; the 20% limit is unchanged. Measured overhead on an idle laptop is 2–5%. The two bar-close batches (50 symbols closing together) cost about twice the baseline (1.7 ms against 0.85 ms) and stay outside p95, before and after this change.

**Source files merged:** `docs/business-spec.md` §6.5, §7 (`F-10`, `F-11`, `BR-53`…`BR-55`, `BR-60`…`BR-66`), `docs/technical-design.md` §4.4, §4.6, `TD-01`, `TD-05`…`TD-07`, `TD-11`, `docs/superpowers/plans/2026-11-30-s7-overview.md`, `docs/superpowers/plans/2026-11-30-p4-s7-derivatives-risk.md`, `docs/superpowers/plans/2026-11-30-p5-s7-alerts.md`.

## Scope & Goal

- **IDs shipped on `feat/p4-s7`:**
  - **P4.3** (`BR-54`, `AT-S7-02`): 1m-bar margin risk check (`marginWarnBps` 80% throttled 30 min, `marginLiquidateBps` 90% forced liquidation in `CONT`, insolvency freeze) + in-app `notifications` foundation.
  - **P4.4** (`BR-53`, `BR-55`, `AT-S7-01`, `AT-S7-03`, `AT-S7-12`, `AT-S7-13`): futures daily bars aggregated from `ohlcv_1m`, nightly daily mark-to-market (`mark-to-market` EOD job + `trading_mark_to_market` Dagster asset), cash settlement of expired VN30 futures (`expire-instruments`, zero fee/tax), and daily live VN30F alias roll inside the ingestor.
  - **P4.5** (`F-10`, `AT-S7-04`): derivatives positions, live margin utilization (yellow ≥ 80%, red ≥ 90%), and live `F − VN30` basis panel on `/trade`.
  - **Task E** (`AT-S7-11`, closes S6 carry-over `AT-S6-03`/`AT-S6-09`): idempotent Playwright E2E seed (`globalSetup`) and GitHub Actions `e2e` job running `test:e2e` + `test:e2e:trading`.
  - **Task F** (`AT-S7-14`): 8 live-session follow-ups (`F1`–`F8`) from the 2026-11-30 live session, including the 2-hour offline replay memory soak (`docs/superpowers/notes/s7-memory-soak.md`).
- **IDs shipped on `feat/p5-s7` (stacked on `feat/p4-s7`):**
  - **P5.1** (`F-11`, `BR-60`, `BR-64`, `AT-S7-05`): alert condition DSL (`≤ 3` clauses, `validateCondition`, `isTickPriceCondition`, generated Pydantic models), `alerts` + `alert_events` migration, authenticated CRUD API (`/api/v1/alerts`) with 50-active limit (`FOR UPDATE`) and 90-day default expiry, and `alerts:changed` Valkey pub/sub.
  - **P5.2** (`BR-61`…`BR-65`, `AT-S7-06`, `AT-S7-07`): pure Python condition evaluator, `IndicatorBank`, `may_fire` firing policy, `AlertEngine` + `PgAlertStore` wired into `Processor` with exactly-once firings across restarts, and replay demo test on Valkey db 11.
  - **P5.3** (`BR-64`, `BR-66`, `AT-S7-08`, `AT-S7-09`): `alerts_1d` (`nightly_eod`) and `alerts_housekeeping` (`preopen_reference`) Dagster assets + `evaluate-alerts` CLI.
- **Deferred to S8/S9:** `P6.0` dbt foundation (`AT-S7-10`, Ruling 8); web alert UI & notification channels (`P5.4`–`P5.6`).

## Decisions locked (Overview Rulings 1–10 + Implementation Rulings)

| Ruling | Final state | Notes / implementation changes |
|---|---|---|
| 1 `notifications` in S7 | In-app only: `notifications(id, user_id, type, payload, dedupe_key, created_at, read_at)` (`UNIQUE (user_id, dedupe_key)`), `@gemtrade/notification-store`, `GET /api/v1/notifications` (keyset cursor `<createdAt>|<id>`, `limit` 1–100 default 20), WS `user:{userId}` event `{evt: "notification", id, type}`. Producers insert inside their business transaction; channels, `notification_deliveries`, quiet hours, and bell UI stay in S8 (`P5.4`–`P5.6`). | Shipped in P4 Task 1 (`a0f6060`, `3059619`). |
| 2 Notification types | Closed enum `NOTIFICATION_TYPES`: `alert_fired`, `alert_expired`, `alert_disabled`, `margin_warning`, `margin_liquidation`, `futures_settled` (enforced by Zod `notificationTypeSchema` and DB `CHECK`). | All 6 types landed in migration `20270222000001_notifications.sql` so P5 needs no table DDL. |
| 3 Liquidation order (`BR-54`) | Cancel all open `origin = 'user'` futures orders on the account first (`cancelOpenUserFuturesOrders`), re-read state, subtract open `origin = 'liquidation'` orders (`listOpenLiquidationSteps`), then `planLiquidation` closes 1 contract at a time from the position with the most negative unrealized P&L (tie-break: larger `|netQuantity|`, then ascending `symbol`) until `assessMarginRisk` returns `ok` (or all positions closed if `insolvent`). | Merged per-symbol into `MKT` orders with `origin = 'liquidation'`, `client_order_id = liq_{barTsMs}_{symbol}`, `margin_price` = ceiling; filled immediately via `fillMarketOrderNow` after commit. |
| 4 Final cash settlement (`BR-55`) | Zero fee and zero tax on expiry settlement (`finalSettlementPnl`), settled against `ohlcv_1d.close` of `future_details.underlying_index` (`VN30`) on `last_trading_date`. | Locked in golden fixture `packages/contracts/fixtures/rules/futures-settlement.json` and `docs/srs/08-derivatives.md`. |
| 5 Risk thresholds in rule params | `futuresRuleParamsSchema` adds `marginWarnBps` (default `8000`, 80%) and `marginLiquidateBps` (default `9000`, 90%) with Zod defaults so existing `market_rule_sets` rows parse unchanged (`TD-05`). | Verified by `packages/db/src/market-rules.db.test.ts` (`d85d0c0`). |
| 6 1D alerts engine | 1D alerts reuse the Python streaming evaluator (`IndicatorBank`, `evaluate_condition`, `may_fire`) so 1m and 1D share identical semantics and indicator values (`BR-24`, `BR-62`). | Shipped in P5 Tasks 3 & 6 (`2814a37`, `0ca15f2`). |
| 7 dbt `analytics` schema | Moves with `P6.0` to S8/S9. | Deferred with Ruling 8. |
| 8 `P6.0` dbt deferred | No `dbt-core` / `dagster-dbt` dependency, migration, or Dockerfile change in S7; `AT-S7-10` deferred to S8/S9. | Confirmed by user 2026-11-30. |
| 9 Futures daily bars from `ohlcv_1m` | `ohlcv_1d` from DNSE daily history has 0 futures rows. `build_futures_daily_bars` aggregates each contract's VN-date `ohlcv_1m` (open first, high max, low min, close last including ATC, volume sum) into `ohlcv_1d` with `source = 'ohlcv_1m'` in `nightly_eod` before MTM. | Shipped in P4 Task 4a (`f959bc3`). |
| 10 Daily VN30F alias roll | `AliasResolver` re-resolves `VN30F1M`/`VN30F2M` from `continuous_futures_on` whenever the ingestor's VN trading date changes; `run_ingestor` unsubscribes expired contracts and subscribes the new front contract without restart. Direct contract symbols are never unsubscribed. | Shipped in P4 Task 5a (`8de4b1c`). Live roll on `2026-12-18` remains user-only (`AT-S7-13` 🟡). |
| Impl A (Task 4a DAG edges) | `futures_daily_bars` depends on `[ohlcv_1d, trading_calendar]`, and `indicators_daily` depends on `[ohlcv_1d, futures_daily_bars]`. Ensures `trading_calendar` has today's row before checking it, and keeps the `rows_match_ohlcv` asset check green once futures rows appear in `ohlcv_1d`. | Cost if wrong: ~1 s extra serial edge in `nightly_eod`. |
| Impl B (Task F2 stale quotes) | `Processor._ensure_trading_date` calls `Processor._clear_stale_quotes` to remove prior-VN-date `quote:*` hashes for non-listed / stale symbols at trading-date rollover, without breaking historical replay tests. | Single writer cleans all readers; requires processor rollover/restart if written externally. |
| Impl C (Task F7 HNX PLO) | `LivePhases.record` ignores post-close same-VN-date `CONT` transitions after `CLOSED` (when `>= POST_CLOSE_GUARD_TIME` = 14:30 VN or after an open phase) across both WebSocket stream and 60 s REST snapshots without adding a `PLO` phase to contracts. | Covers both stream and REST paths at one choke point. |

## Section P4 — Derivatives Risk, MTM, Expiry, Alias Roll & Web UI

### 1. Notifications foundation (P4 Task 1)

- **Schema:** `db/migrations/20270222000001_notifications.sql` creates `notifications(id, user_id, type, payload, dedupe_key, created_at, read_at)` with `UNIQUE (user_id, dedupe_key)` and index `notifications_user_created_idx` on `(user_id, created_at DESC)`.
- **Contracts & Store:** `packages/contracts/src/notifications.ts` (`NOTIFICATION_TYPES`, `notificationTypeSchema`, `notificationSchema`, `notificationListSchema`, `notificationsQuerySchema`, `DEFAULT_NOTIFICATIONS_LIMIT = 20`, `MAX_NOTIFICATIONS_LIMIT = 100`) and `packages/contracts/src/ws.ts` (`userEventSchema` extended with `{ evt: "notification", id, type }`). `packages/notification-store/src/notifications.ts` exports `insertNotification` (transactional, `ON CONFLICT (user_id, dedupe_key) DO NOTHING`), `publishNotification` (`user:{userId}`), and `listNotifications` (keyset pagination).
- **API:** `apps/api/src/notifications/routes.ts` (`notificationsRoutes`) exposes `GET /api/v1/notifications` behind `requireVerifiedUser`.

### 2. Margin risk & forced liquidation (P4 Tasks 2–3, `BR-54`)

- **Pure rules (`packages/trading-core/src/risk.ts`):** `marginUtilizationBps` (`⌊marginInUse × 10_000 / netAsset⌋`, `null` when `netAsset <= 0`), `assessMarginRisk` (`ok` / `warn` / `liquidate` / `insolvent`), and `planLiquidation` (1-contract greedy steps from most negative unrealized P&L). Locked by golden fixture `packages/contracts/fixtures/rules/futures-risk.json` (`risk.golden.test.ts`) and property tests (`risk.property.test.ts`).
- **Worker runtime (`apps/worker/src/risk/`):**
  - `FuturesMarkBook` (`futures-mark-book.ts`) maintains latest futures 1m closes in memory, seeded on startup via `seedFuturesMarkBook` (`packages/trading-store/src/futures.ts`).
  - After matching orders on a futures 1m bar (`apps/worker/src/matcher/matcher.ts`), worker updates `FuturesMarkBook` and runs `runRiskCheck` (`risk-check.ts`) using `phase:DERIVATIVES` from `sys:state`.
  - For each active account holding the contract (`listAccountsWithPosition`), inside `lockAccount`:
    - `warn` (or `liquidate` outside `CONT`): throttled via Valkey `risk:warn:{accountId}` (`SET NX EX 1800`, 30 min), writes `margin_warning` notification and publishes to `user:{userId}`.
    - `liquidate` in `CONT` (`liquidate.ts`): `cancelOpenUserFuturesOrders` → `listOpenLiquidationSteps` (backed by partial index `orders_open_liquidation_by_account` in `db/migrations/20270222000002_orders_liquidation_index.sql`) → `planLiquidation` → inserts `MKT` orders (`origin = 'liquidation'`, `client_order_id = liq_{barTsMs}_{symbol}`) → `insertNotification` (`margin_liquidation`, `dedupe_key = liq:{accountId}:{barTsMs}`) → `fillMarketOrderNow` after commit.
    - `insolvent` (`netAsset <= 0`): liquidates all open positions in `CONT` and calls `freezeAccount` (`paper_accounts.status = 'frozen'`).

### 3. Futures daily bars from `ohlcv_1m` (P4 Task 4a, Ruling 9)

- `data/src/gemtrade_data/jobs/futures_daily_bars.py` (`build_futures_daily_bars`) aggregates `ohlcv_1m` per VN trading date (`Asia/Ho_Chi_Minh`) for `instruments.kind = 'future'` and upserts into `ohlcv_1d` (`source = 'ohlcv_1m'`). Contracts without 1m bars on date D get no row (MTM reports them in `missingPrices`).
- Wired into `data/src/gemtrade_data/jobs/entrypoints.py` and Dagster `data/src/gemtrade_data/orchestration/assets.py` as asset `futures_daily_bars` in `nightly_eod` (`deps=[ohlcv_1d, trading_calendar]`, upstream of `indicators_daily` and `trading_mark_to_market`).

### 4. Daily mark-to-market (P4 Task 4, `BR-53`)

- **Core & Store:** `markToMarket` (`packages/trading-core/src/futures.ts`), `markToMarketPostings` (`packages/trading-core/src/derivatives-policy.ts`), `markFuturesToMarket` (`packages/trading-store/src/futures-mtm.ts`), and `saveFuturesPositionPrices` (`packages/trading-store/src/futures.ts`).
- **Ledger & Job:** Migration `20270222000003_ledger_kind_futures.sql` adds `futures_mtm` and `futures_settlement` to `ledger_journals.kind`. Each `(account, symbol)` is idempotent on `mtm:{tradingDate}:{symbol}:{accountId}` (netting against `sys.mtm`), updates `last_settle_price`, reports missing closes in `missingPrices` (`partial`), and calls `freezeAccount` if `netAsset <= 0` post-MTM.
- **EOD & Dagster:** `INTERNAL_JOB_NAMES` (`packages/contracts/src/internal-jobs.ts`) adds `mark-to-market`; `apps/worker/src/eod/jobs.ts` dispatches it; Dagster `trading_mark_to_market` runs in `nightly_eod` after `futures_daily_bars` and before `trading_ledger_reconcile`.

### 5. Futures expiry cash settlement (P4 Task 5, `BR-55`)

- `finalSettlementPnl` (`packages/trading-core/src/futures.ts`) and `settleExpiredFutures` (`packages/trading-store/src/futures-expiry.ts`), invoked by `expire-instruments` (`apps/worker/src/eod/jobs.ts`).
- Contracts with `future_details.last_trading_date < tradingDate` and `instruments.status <> 'expired'` settle against `ohlcv_1d.close` of `future_details.underlying_index` (`VN30`) on `last_trading_date`, with **zero fee and zero tax**.
- Expires open orders on the contract, posts `futures_settlement` (`idempotency_key = futx:{symbol}:{accountId}`), zeros `fut.position`, inserts `futures_settled` notification (`dedupe_key = futx:{symbol}:{accountId}`), writes `instrument_settlements`, and sets `instruments.status = 'expired'`.

### 6. Ingestor daily VN30F alias roll (P4 Task 5a, Ruling 10)

- `AliasResolver` (`data/src/gemtrade_data/realtime/alias_resolver.py`) queries `continuous_futures_on` for requested aliases (`VN30F1M`, `VN30F2M`) on each VN trading-date change.
- `run_ingestor` (`data/src/gemtrade_data/realtime/ingestor.py`) calls `refresh()` and updates subscriptions dynamically via `subscribe`/`unsubscribe` on `DnseStreamSource` (`dnse_stream.py`) and `RestPollSource` (`rest_poll.py`), logging `alias roll <ALIAS>: <old> -> <new>`.

### 7. Derivatives panel on `/trade` (P4 Task 6, `F-10`)

- `apps/web/src/trading/DerivativesPanel.tsx` + `apps/web/src/trading/derivatives-view.ts` (`buildDerivativesView`) render on `/trade` (`TradePage.tsx`) when the derivatives account is selected.
- Displays net positions (Long/Short), avg price, `lastSettlePrice`, live mark, unrealized P&L, live `F − VN30` basis (`futuresBasis`, moved to shared `apps/web/src/lib/futures-basis.ts`), net asset, margin in use, margin available, and utilization bar (yellow ≥ 80%, red ≥ 90%) using `marginUtilizationBps` and `assessMarginRisk` from `@gemtrade/trading-core`.

## Section Task E — Playwright E2E in CI (`AT-S7-11`)

- Created `apps/web/e2e/support/seed.ts` (`globalSetup`), wired into both `apps/web/playwright.config.ts` and `apps/web/playwright.trading.config.ts`.
- Idempotently (`ON CONFLICT DO NOTHING`) seeds `FPT` and `VNINDEX` instruments from `data/tests/fixtures/dnse_instruments_sto_st.json`, `ohlcv_1d` from `data/tests/fixtures/dnse_ohlc_fpt.json` (plus warm-up bars), and runs `uv run gemtrade-data compute-indicators --symbols FPT`.
- Added GitHub Actions job `e2e` in `.github/workflows/ci.yml` (`needs: [build]`, services: TimescaleDB, Valkey, Mailpit) running `pnpm --filter @gemtrade/web test:e2e` and `test:e2e:trading`, with HTML report (`apps/web/playwright-report`) uploaded on failure.
- Verified locally with double-run idempotency (`test:e2e` 5/5 ×2, `test:e2e:trading` 3/3 ×2) and CI HTML reporter check. `AT-S7-11` ✅: both suites green on GitHub Actions (`fb2d05e`, run 46934410375).

## Section Task F — Live-session follow-ups (`F1`–`F8`, `AT-S7-14`)

- **F1 (INFO logging):** `data/src/gemtrade_data/logging_setup.py` (`configure_logging`, `LOG_FORMAT`, honors `LOG_LEVEL`, default `INFO`, `force=True`) wired into `cli.py` long-running entrypoints (`data/tests/test_logging_setup.py`).
- **F2 (Stale `UNKNOWN` quotes):** `Processor._clear_stale_quotes` (`data/src/gemtrade_data/realtime/processor.py`) clears stale prior-VN-date `quote:*` hashes on trading-date rollover (`data/tests/test_processor_stale_quotes.py`).
- **F3 (`srs/04` internal jobs):** `docs/srs/04-api-and-contracts.md` documents `POST /internal/jobs/{name}` with Bearer token and JSON body `{"tradingDate": "YYYY-MM-DD"}`, including `mark-to-market`, and Dagster job `corporate_actions` / asset `corporate_actions_sync`.
- **F4 (DNSE corporate `source_skipped`):** Audited all 52 live rows in `data/tests/fixtures/corporate_events/dnse/market_corporate_actions.json` (20 parsed + 32 out-of-scope: 18 written ballots, 8 EGM, 4 AGM, 2 paid rights offerings; 0 missed dividends/bonuses). Documented in `docs/superpowers/notes/p3-corporate-actions-sources.md` and pinned in `data/tests/test_dnse_events.py`.
- **F5 (2h offline replay memory soak):** 122-minute replay of `dnse-2026-11-30.parquet` at speed 60 (~20 simulated sessions, 123 samples @ 60 s, `docs/superpowers/notes/s7-memory-soak.md`, `docs/srs/03-realtime.md` §7):
  - `ingestor`: **+0.16 MiB/h** (657.5–659.2 MiB, replay Parquet preload) — PASS (`< 5 MiB/h`).
  - `processor`: **+0.05 MiB/h** (57.6–58.9 MiB) — PASS (`< 5 MiB/h`).
  - `archiver`: **+2.83 MiB/h** (152.9–171.5 MiB, 50k-row flush sawtooth) — PASS (`< 5 MiB/h`).
  - `valkey`: plateaued at **234.6 MiB** (`< 256 MiB`, 0 OOMs) once `md:ticks` and `md:bars:1m` hit `MAXLEN`. Production VPS should allocate `maxmemory >= 512mb`.
- **F6 (Laptop preopen restart procedure):** Documented pre-08:30 VN realtime restart in `docs/srs/03-realtime.md` and `README.md`.
- **F7 (HNX post-close PLO guard):** `LivePhases.record` (`data/src/gemtrade_data/realtime/session_hours.py`, `POST_CLOSE_GUARD_TIME = 14:30` VN) ignores same-VN-date `CONT` after `CLOSED` (`data/tests/test_session_hours.py`, `data/tests/test_ingestor_session.py`).
- **F8 (Clock-skew stream auth retry & fail-fast):** `dnse_stream.py` (`_StreamClockSkewError`, `_is_clock_skew_rejection`) retries clock-skew auth rejections with backoff and logs a clock-hint warning once per streak; fatal `DnseStreamAuthError` propagates out of `run_ingestor` (`ingestor.py`) so the container exits non-zero (`data/tests/test_dnse_stream.py`, `data/tests/test_ingestor_session.py`).

## Section P5 — Alerts (`feat/p5-s7`, Tasks 1–6)

### 1. Alert condition DSL, validator & Pydantic codegen (P5 Task 1, `P5.1`, `F-11`, `TD-01`)

- **Contracts (`packages/contracts/src/alerts.ts`, `packages/contracts/src/market.ts`):** defines `ALERT_OPERATORS` (`>`, `<`, `>=`, `<=`, `crosses_above`, `crosses_below`), `ALERT_TIMEFRAMES` (`1m`, `1D`), `ALERT_MODES` (`once`, `every_bar`, `once_per_day`), `ALERT_STATUSES` (`active`, `paused`, `fired`, `expired`, `instrument_inactive`), `ALERT_MAX_CLAUSES = 3`, `ALERT_COOLDOWN_MIN_SEC = 300`, `ALERT_COOLDOWN_MAX_SEC = 86_400`, `conditionSchema`, `createAlertRequestSchema`, `updateAlertRequestSchema`, `alertSchema`, `alertListSchema`, `validateCondition` (`ALERT_ISSUE_CODES`: `OUTPUT_UNKNOWN`, `OUTPUT_REQUIRED`, `BOTH_CONST`, `CROSS_NEEDS_SERIES`, `VOLUME_VS_PRICE`), and `isTickPriceCondition`.
- **Codegen & fixtures:** `packages/contracts/scripts/gen.mjs` exports alert schemas to `packages/contracts/generated/schema/contracts.schema.json` and strict Pydantic models (`Condition`, `Clause`, `IndicatorOperand`, etc.) to `data/src/gemtrade_data/contracts/_generated.py`. Shared golden cases live in `packages/contracts/fixtures/alerts/conditions.json` and are verified by both `packages/contracts/src/alerts.test.ts` (112/112) and `data/tests/test_contracts_alerts.py` (37/37).

### 2. Alerts schema & CRUD API (P5 Task 2, `P5.1`, `BR-60`, `BR-64`)

- **Schema:** `db/migrations/20270222000004_alerts.sql` creates `alerts` (partial index `alerts_active_timeframe_idx` on `(timeframe, status) WHERE status = 'active'`, index `alerts_user_created_idx` on `(user_id, created_at DESC)`, `CHECK (cooldown_sec >= 300)`) and `alert_events` with `UNIQUE (alert_id, bar_ts)`.
- **API (`apps/api/src/alerts/routes.ts`, `queries.ts`, `publish.ts`):** `GET/POST /api/v1/alerts`, `GET/PATCH/DELETE /api/v1/alerts/:id` behind `requireVerifiedUser`.
  - Enforces `MAX_ACTIVE_ALERTS = 50` atomically using `FOR UPDATE` on `users` (verified with concurrent mutation RED→GREEN test), sets default `expires_at = now + ALERT_TTL_DAYS` (90 days), validates symbol is `listed` (`ALERT_INSTRUMENT_INACTIVE`), and maps condition validation failures to `400 ALERT_CONDITION_INVALID` (`AlertConditionInvalidError` with `issues`).
  - Publishes `{"id", "op": "upsert" | "delete"}` on `ALERTS_CHANGED_CHANNEL` (`alerts:changed`) after commit.
  - Vietnamese error messages added in `apps/web/src/auth/error-messages.ts`. Verified by `apps/api/src/alerts/routes.db.test.ts` (API DB 153/153).

### 3. Pure Python evaluator, `IndicatorBank` & firing policy (P5 Task 3, `P5.2`, `BR-61`…`BR-63`)

- **Modules (`data/src/gemtrade_data/alerts/`):**
  - `model.py`: `BarInput`, `AlertState` (pure dataclasses, zero I/O).
  - `indicator_bank.py`: `IndicatorBank` and `indicator_key` wrap incremental `indicators/streams.py` so each `(symbol, indicator_key)` is computed once per closed bar and shared across alerts (`BR-24`).
  - `evaluator.py`: `SeriesSnapshot`, `evaluate_condition` (cross-up `prev_a <= prev_b and curr_a > curr_b`, cross-down `prev_a >= prev_b and curr_a < curr_b`, `BR-62`), and `evaluate_tick_price` (price-vs-const comparison on live ticks).
  - `firing_policy.py`: `may_fire` enforces `once`, `every_bar` (max 1/bar + `cooldown_sec`), and `once_per_day` (VN trading date + `cooldown_sec`).
- Verified by `data/tests/test_alert_evaluator.py` and `data/tests/test_alert_firing_policy.py` (709 unit tests incl. 58 new alert tests).

### 4. `AlertEngine` & `PgAlertStore` in `Processor` (P5 Task 4, `P5.2`, `BR-61`, `BR-65`, `TD-07`)

- **Store (`data/src/gemtrade_data/alerts/store.py`):** `AlertStore` protocol and `PgAlertStore` (`load_active`, `load_one`, `load_recent_bars_1m` via `realtime/bars_repo.py`, `record_firing`). `record_firing` atomically inserts `alert_events` (`ON CONFLICT (alert_id, bar_ts) DO NOTHING`), updates `alerts` (`last_fired_at`, `last_fired_bar_ts`, and `status = 'fired'` when `once`), and inserts `notifications` (`type = 'alert_fired'`, `dedupe_key = alert:{alert_id}:{bar_ts_ms}`) in one Postgres transaction.
- **Engine (`data/src/gemtrade_data/alerts/engine.py`) & `Processor` (`realtime/processor.py`, `cli.py`):**
  - `Processor` subscribes to `alerts:changed` (`ALERTS_CHANGED_CHANNEL` from contracts, `AlertChangeEvent` payload) alongside `sys:session`, applies `upsert`/`delete`, resyncs with Postgres every 60 s, and warms up `IndicatorBank` from `load_recent_bars_1m` (up to 600 bars).
  - Tick-price alerts use a sorted threshold index + `bisect` and fire on any tick where `price >= X` / `price <= X` holds (a level, not a crossing), mid-minute without waiting for bar close (`AT-S7-07`).
  - Revised closed bars (`bar.start_ms <= _last_closed_ms[symbol]`) are ignored so indicators are never double-pushed.
  - `AlertEngine.commit_firing` re-checks active state and `may_fire` before calling `PgAlertStore.record_firing` **before** `pipe.execute()` (XACK). A DB error parks the firing in `proc:alerts:pending` in the same MULTI as the XACK and retries it later (see Drift 2026-12-02). `user:{userId}` `{"evt":"notification","id":…,"type":"alert_fired"}` is published **after** `pipe.execute()`.
- **Verification:** `data/tests/test_alert_store.py`, `data/tests/test_alert_engine.py`, and slow perf benchmark `data/tests/test_alert_engine_perf.py` (**+5.3% p95 overhead** with 1,000 active alerts — 500 tick-price + 500 bar across 50 symbols and 5,000 ticks, well within the ≤ 20% budget).

### 5. Replay demo test across processor restart (P5 Task 5, `P5.2`, `AT-S7-06`, `BR-65`)

- `data/scripts/build_alert_fixture.py` generated deterministic fixture `data/tests/fixtures/alerts/fpt_1m_rsi_dip.jsonl` (FPT 1m bars dipping RSI(14) below 30).
- `data/tests/test_alerts_replay.py` (3/3 passed on Valkey db 11, RED mutation proof verified) replays the fixture through `Processor` + `AlertEngine` + `PgAlertStore`, restarts `Processor` mid-stream, and proves `RSI(14) < 30, 1m, once` produces exactly 1 `alert_events` row and 1 `alert_fired` notification (no duplicate firing on restart), plus verifies mid-minute tick-price firing (`AT-S7-07`).

### 6. Daily `alerts_1d`, `alerts_housekeeping` & `evaluate-alerts` CLI (P5 Task 6, `P5.3`, `BR-64`, `BR-66`, `AT-S7-08`, `AT-S7-09`)

- **Jobs (`data/src/gemtrade_data/jobs/alerts_daily.py`, `jobs/entrypoints.py`, `cli.py`):**
  - `evaluate_daily_alerts` (entrypoint `evaluate_alerts_1d`, CLI `gemtrade-data evaluate-alerts [--date]`) loads active `1D` alerts, fetches up to `MAX_DAILY_BARS = 600` rows from `ohlcv_1d` through `trading_date`, skips symbols missing a bar on `trading_date` with a warning (`skipped_missing_bar`, verified with missing-bar RED→GREEN mutation), reuses `IndicatorBank` + `evaluate_condition` + `may_fire`, commits via `PgAlertStore.record_firing` (`bar_ts` = 00:00 VN), and publishes `user:{user_id}` post-commit.
  - `run_alert_housekeeping` (entrypoint `alert_housekeeping`) transitions `active` alerts with `expires_at <= now` to `expired` (`alert_expired`, `dedupe_key = alert-expired:{id}`) and `active`/`paused` alerts on `expired`/`delisted` instruments to `instrument_inactive` (`alert_disabled`, `dedupe_key = alert-disabled:{id}`), then publishes `alerts:changed` and `user:{user_id}` post-commit; 100% idempotent on re-run.
- **Dagster (`orchestration/assets.py`, `orchestration/resources.py`):**
  - `alerts_1d` (`EOD_GROUP`, `deps=[indicators_daily, futures_daily_bars]`).
  - `alerts_housekeeping` (`PREOPEN_GROUP`, `deps=[trading_instrument_expiry]`).
- Verified by `data/tests/test_alerts_daily.py` and `data/tests/test_orchestration.py` (718 unit, 25 DB/Valkey alert+orchestration tests, mypy 88 files, ruff clean).

## Architecture / File map

- **Migrations:** `db/migrations/20270222000001_notifications.sql`, `db/migrations/20270222000002_orders_liquidation_index.sql`, `db/migrations/20270222000003_ledger_kind_futures.sql`, `db/migrations/20270222000004_alerts.sql`.
- **Contracts & Notifications:** `packages/contracts/src/notifications.ts`, `packages/contracts/src/alerts.ts`, `packages/contracts/src/market.ts`, `packages/contracts/src/market-rules.ts`, `packages/contracts/src/internal-jobs.ts`, `packages/contracts/src/ws.ts`, `packages/contracts/scripts/gen.mjs`, `packages/contracts/fixtures/rules/futures-risk.json`, `packages/contracts/fixtures/rules/futures-settlement.json`, `packages/contracts/fixtures/alerts/conditions.json`, `packages/notification-store/src/notifications.ts`, `apps/api/src/notifications/routes.ts`, `apps/api/src/alerts/routes.ts`, `apps/api/src/alerts/queries.ts`, `apps/api/src/alerts/publish.ts`.
- **Trading Core & Store:** `packages/trading-core/src/risk.ts`, `packages/trading-core/src/futures.ts`, `packages/trading-core/src/derivatives-policy.ts`, `packages/trading-core/src/money.ts`, `packages/trading-store/src/futures.ts`, `packages/trading-store/src/futures-mtm.ts`, `packages/trading-store/src/futures-expiry.ts`.
- **Worker:** `apps/worker/src/risk/futures-mark-book.ts`, `apps/worker/src/risk/risk-check.ts`, `apps/worker/src/risk/liquidate.ts`, `apps/worker/src/matcher/matcher.ts`, `apps/worker/src/eod/jobs.ts`.
- **Data, Realtime & Alerts:** `data/src/gemtrade_data/alerts/model.py`, `data/src/gemtrade_data/alerts/indicator_bank.py`, `data/src/gemtrade_data/alerts/evaluator.py`, `data/src/gemtrade_data/alerts/firing_policy.py`, `data/src/gemtrade_data/alerts/store.py`, `data/src/gemtrade_data/alerts/engine.py`, `data/src/gemtrade_data/jobs/futures_daily_bars.py`, `data/src/gemtrade_data/jobs/alerts_daily.py`, `data/src/gemtrade_data/jobs/entrypoints.py`, `data/src/gemtrade_data/orchestration/assets.py`, `data/src/gemtrade_data/orchestration/resources.py`, `data/src/gemtrade_data/realtime/alias_resolver.py`, `data/src/gemtrade_data/realtime/ingestor.py`, `data/src/gemtrade_data/realtime/dnse_stream.py`, `data/src/gemtrade_data/realtime/rest_poll.py`, `data/src/gemtrade_data/realtime/processor.py`, `data/src/gemtrade_data/realtime/bars_repo.py`, `data/src/gemtrade_data/realtime/session_hours.py`, `data/src/gemtrade_data/logging_setup.py`, `data/src/gemtrade_data/cli.py`.
- **Web & E2E CI:** `apps/web/src/trading/DerivativesPanel.tsx`, `apps/web/src/trading/derivatives-view.ts`, `apps/web/src/trading/TradePage.tsx`, `apps/web/src/lib/futures-basis.ts`, `apps/web/src/auth/error-messages.ts`, `apps/web/e2e/support/seed.ts`, `apps/web/playwright.config.ts`, `apps/web/playwright.trading.config.ts`, `.github/workflows/ci.yml`.

## Key gotchas, Measurements & Minor Findings

- **Stryker mutation score (`packages/trading-core`):** **77.71%** after P4 Task 4 (up from 76.85% in S6; threshold `break: 73`).
- **Alert engine overhead (`data/tests/test_alert_engine_perf.py`):** **+5.3% p95 overhead** on `Processor` with 1,000 active alerts (500 tick-price + 500 bar across 50 symbols, 5,000 ticks; budget `≤ 20%`).
- **Valkey test DB isolation (`lessons.md` §B):** data alert tests use Valkey **db 11** (api 15, worker 14, E2E 13, P3.8 integration 12).
- **Alert firing durability:** firings that could not reach Postgres live only in `proc:alerts:pending` until committed; never `FLUSHDB` the realtime Valkey db while Postgres is down.
- **Valkey soak headroom:** At 256 MiB `maxmemory`, full `md:ticks` + `md:bars:1m` streams plateaued at 234.6 MiB (~22 MiB headroom). Increase `maxmemory` to `>= 512mb` on VPS (P8).
- **Live-only verification still pending:** `AT-S7-13` (live alias roll on `2026-12-18` after `41I1GC000` expires on `2026-12-17`) is unit-tested only; real-day roll is user-only.
- **Minor non-blocking review notes deferred:**
  - `trading-core`: `floorRatioBps` denominator safe-int guard; shared `positionUnrealizedPnl` helper.
  - `worker` / `trading-store`: multi-step `client_order_id` suffix stability on partial retries, insolvent-outside-`CONT` notification test, same-day-flip MTM DB test, `pnl === 0` / short / open-order expiry cases, shared `expireOpenOrdersOn` helper.
  - `contracts` / `api` (P5): `issue.path` assertion and catalog invariant throw in `alerts.ts`; `app.close()` in `afterEach` and skipping `upsert` emit on idempotent `PATCH /alerts/:id`.
  - `data`: TimescaleDB range-filter optimization for `ohlcv_1m` in `futures_daily_bars`, `rest_poll.py` remove guard, `cli.py` nested DB conn cleanup; extra negative cases in `TestEvaluateTickPrice`, `every_status == "active"` assertion in `test_alerts_replay.py`, `GemtradeResource` Redis client reuse, and shared helpers between `alerts_daily.py` & `alerts/engine.py`.
  - `web`: `-0` normalization via `markToMarket`, post-mount live-tick & insolvent UI test.
