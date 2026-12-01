# Derivatives Risk, MTM, Expiry, E2E CI & Live Follow-ups — S7 (merged spec + plan)

**Status:** In progress on `feat/p4-s7` (2026-12-01) — Section P4 (Tasks 1–7), Task E, and Task F are code-complete and verified locally (awaiting CI after push). Section P5 (alerts, `AT-S7-05`–`AT-S7-09`) will be added on `feat/p5-s7`. Verify against `packages/contracts/`, `packages/notification-store/`, `packages/trading-core/`, `packages/trading-store/`, `apps/api/src/notifications/`, `apps/worker/src/risk/`, `apps/worker/src/eod/`, `apps/web/src/trading/`, `apps/web/e2e/`, `data/src/gemtrade_data/`, `db/migrations/`, and `.github/workflows/ci.yml` before relying on it.

**Source files merged:** `docs/business-spec.md` §6.5, §7 (`F-10`, `BR-53`…`BR-55`), `docs/technical-design.md` §4.4, §4.6, `TD-05`…`TD-07`, `TD-11`, `docs/superpowers/plans/2026-11-30-s7-overview.md`, `docs/superpowers/plans/2026-11-30-p4-s7-derivatives-risk.md`.

## Scope & Goal

- **IDs shipped on `feat/p4-s7`:**
  - **P4.3** (`BR-54`, `AT-S7-02`): 1m-bar margin risk check (`marginWarnBps` 80% throttled 30 min, `marginLiquidateBps` 90% forced liquidation in `CONT`, insolvency freeze) + in-app `notifications` foundation.
  - **P4.4** (`BR-53`, `BR-55`, `AT-S7-01`, `AT-S7-03`, `AT-S7-12`, `AT-S7-13`): futures daily bars aggregated from `ohlcv_1m`, nightly daily mark-to-market (`mark-to-market` EOD job + `trading_mark_to_market` Dagster asset), cash settlement of expired VN30 futures (`expire-instruments`, zero fee/tax), and daily live VN30F alias roll inside the ingestor.
  - **P4.5** (`F-10`, `AT-S7-04`): derivatives positions, live margin utilization (yellow ≥ 80%, red ≥ 90%), and live `F − VN30` basis panel on `/trade`.
  - **Task E** (`AT-S7-11`, closes S6 carry-over `AT-S6-03`/`AT-S6-09`): idempotent Playwright E2E seed (`globalSetup`) and GitHub Actions `e2e` job running `test:e2e` + `test:e2e:trading`.
  - **Task F** (`AT-S7-14`): 8 live-session follow-ups (`F1`–`F8`) from the 2026-11-30 live session, including the 2-hour offline replay memory soak (`docs/superpowers/notes/s7-memory-soak.md`).
- **Pending on `feat/p5-s7`:** `P5.1`–`P5.3` (`F-11`, `BR-60`…`BR-66`, `AT-S7-05`–`AT-S7-09`).
- **Deferred to S8/S9:** `P6.0` dbt foundation (`AT-S7-10`, Ruling 8).

## Decisions locked (Overview Rulings 1–10 + Implementation Rulings)

| Ruling | Final state | Notes / implementation changes |
|---|---|---|
| 1 `notifications` in S7 | In-app only: `notifications(id, user_id, type, payload, dedupe_key, created_at, read_at)` (`UNIQUE (user_id, dedupe_key)`), `@gemtrade/notification-store`, `GET /api/v1/notifications` (keyset cursor `<createdAt>|<id>`, `limit` 1–100 default 20), WS `user:{userId}` event `{evt: "notification", id, type}`. Producers insert inside their business transaction; channels, `notification_deliveries`, quiet hours, and bell UI stay in S8 (`P5.4`–`P5.6`). | Shipped in P4 Task 1 (`a0f6060`, `3059619`). |
| 2 Notification types | Closed enum `NOTIFICATION_TYPES`: `alert_fired`, `alert_expired`, `alert_disabled`, `margin_warning`, `margin_liquidation`, `futures_settled` (enforced by Zod `notificationTypeSchema` and DB `CHECK`). | All 6 types landed in migration `20270222000001_notifications.sql` so P5 needs no table DDL. |
| 3 Liquidation order (`BR-54`) | Cancel all open `origin = 'user'` futures orders on the account first (`cancelOpenUserFuturesOrders`), re-read state, subtract open `origin = 'liquidation'` orders (`listOpenLiquidationSteps`), then `planLiquidation` closes 1 contract at a time from the position with the most negative unrealized P&L (tie-break: larger `|netQuantity|`, then ascending `symbol`) until `assessMarginRisk` returns `ok` (or all positions closed if `insolvent`). | Merged per-symbol into `MKT` orders with `origin = 'liquidation'`, `client_order_id = liq_{barTsMs}_{symbol}`, `margin_price` = ceiling; filled immediately via `fillMarketOrderNow` after commit. |
| 4 Final cash settlement (`BR-55`) | Zero fee and zero tax on expiry settlement (`finalSettlementPnl`), settled against `ohlcv_1d.close` of `future_details.underlying_index` (`VN30`) on `last_trading_date`. | Locked in golden fixture `packages/contracts/fixtures/rules/futures-settlement.json` and `docs/srs/08-derivatives.md`. |
| 5 Risk thresholds in rule params | `futuresRuleParamsSchema` adds `marginWarnBps` (default `8000`, 80%) and `marginLiquidateBps` (default `9000`, 90%) with Zod defaults so existing `market_rule_sets` rows parse unchanged (`TD-05`). | Verified by `packages/db/src/market-rules.db.test.ts` (`d85d0c0`). |
| 6 1D alerts engine | 1D alerts reuse the Python streaming evaluator (shared semantics with 1m alerts). | Scheduled for `feat/p5-s7`. |
| 7 dbt `analytics` schema | Moves with `P6.0` to S8/S9. | Deferred with Ruling 8. |
| 8 `P6.0` dbt deferred | No `dbt-core` / `dagster-dbt` dependency, migration, or Dockerfile change in S7; `AT-S7-10` deferred to S8/S9. | Confirmed by user 2026-11-30. |
| 9 Futures daily bars from `ohlcv_1m` | `ohlcv_1d` from DNSE daily history has 0 futures rows. `build_futures_daily_bars` aggregates each contract's VN-date `ohlcv_1m` (open first, high max, low min, close last including ATC, volume sum) into `ohlcv_1d` with `source = 'ohlcv_1m'` in `nightly_eod` before MTM. | Shipped in P4 Task 4a (`f959bc3`). |
| 10 Daily VN30F alias roll | `AliasResolver` re-resolves `VN30F1M`/`VN30F2M` from `continuous_futures_on` whenever the ingestor's VN trading date changes; `run_ingestor` unsubscribes expired contracts and subscribes the new front contract without restart. Direct contract symbols are never unsubscribed. | Shipped in P4 Task 5a (`8de4b1c`). Live roll on `2026-12-18` remains user-only (`AT-S7-13` 🟡). |
| Impl A (Task 4a DAG edges) | `futures_daily_bars` depends on `[ohlcv_1d, trading_calendar]`, and `indicators_daily` depends on `[ohlcv_1d, futures_daily_bars]`. Ensures `trading_calendar` has today's row before checking it, and keeps the `rows_match_ohlcv` asset check green once futures rows appear in `ohlcv_1d`. | Cost if wrong: ~1 s extra serial edge in `nightly_eod`. |
| Impl B (Task F2 stale quotes) | `Processor._ensure_trading_date` calls `Processor._clear_stale_quotes` to remove prior-VN-date `quote:*` hashes for non-listed / stale symbols at trading-date rollover, without breaking historical replay tests. | Single writer cleans all readers; requires processor rollover/restart if written externally. |
| Impl C (Task F7 HNX PLO) | `LivePhases.record` ignores post-close same-VN-date `CONT` transitions after `CLOSED` (when `>= POST_CLOSE_GUARD_TIME` = 14:30 VN or after an open phase) across both WebSocket stream and 60 s REST snapshots without adding a `PLO` phase to contracts. | Covers both stream and REST paths at one choke point. |

## Section P4 — Derivatives Risk, MTM, Expiry, Alias Roll & Web UI

### 1. Notifications foundation (P4 Task 1)

- **Schema:** `db/migrations/20270222000001_notifications.sql` creates `notifications(id, user_id, type, payload, dedupe_key, created_at, read_at)` with `UNIQUE (user_id, dedupe_key)` and index `notifications_user_created_idx` on `(user_id, created_at DESC, id DESC)`.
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
- Verified locally with double-run idempotency (`test:e2e` 5/5 ×2, `test:e2e:trading` 3/3 ×2) and CI HTML reporter check. `AT-S7-11` remains 🟡 until green on GitHub Actions after push.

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

## Section P5 — Alerts (`feat/p5-s7`, pending)

> Placeholder: P5.1 (alert DSL + validator), P5.2 (1m/price alerts in `processor`), and P5.3 (`alerts_1d` Dagster asset) covering `F-11`, `BR-60`…`BR-66`, and `AT-S7-05`–`AT-S7-09` will be appended to this archive doc on `feat/p5-s7`.

## Architecture / File map

- **Migrations:** `db/migrations/20270222000001_notifications.sql`, `db/migrations/20270222000002_orders_liquidation_index.sql`, `db/migrations/20270222000003_ledger_kind_futures.sql`.
- **Contracts & Notifications:** `packages/contracts/src/notifications.ts`, `packages/contracts/src/market-rules.ts`, `packages/contracts/src/internal-jobs.ts`, `packages/contracts/src/ws.ts`, `packages/contracts/fixtures/rules/futures-risk.json`, `packages/contracts/fixtures/rules/futures-settlement.json`, `packages/notification-store/src/notifications.ts`, `apps/api/src/notifications/routes.ts`.
- **Trading Core & Store:** `packages/trading-core/src/risk.ts`, `packages/trading-core/src/futures.ts`, `packages/trading-core/src/derivatives-policy.ts`, `packages/trading-core/src/money.ts`, `packages/trading-store/src/futures.ts`, `packages/trading-store/src/futures-mtm.ts`, `packages/trading-store/src/futures-expiry.ts`.
- **Worker:** `apps/worker/src/risk/futures-mark-book.ts`, `apps/worker/src/risk/risk-check.ts`, `apps/worker/src/risk/liquidate.ts`, `apps/worker/src/matcher/matcher.ts`, `apps/worker/src/eod/jobs.ts`.
- **Data & Realtime:** `data/src/gemtrade_data/jobs/futures_daily_bars.py`, `data/src/gemtrade_data/jobs/entrypoints.py`, `data/src/gemtrade_data/orchestration/assets.py`, `data/src/gemtrade_data/realtime/alias_resolver.py`, `data/src/gemtrade_data/realtime/ingestor.py`, `data/src/gemtrade_data/realtime/dnse_stream.py`, `data/src/gemtrade_data/realtime/rest_poll.py`, `data/src/gemtrade_data/realtime/processor.py`, `data/src/gemtrade_data/realtime/session_hours.py`, `data/src/gemtrade_data/logging_setup.py`, `data/src/gemtrade_data/cli.py`.
- **Web & E2E CI:** `apps/web/src/trading/DerivativesPanel.tsx`, `apps/web/src/trading/derivatives-view.ts`, `apps/web/src/trading/TradePage.tsx`, `apps/web/src/lib/futures-basis.ts`, `apps/web/e2e/support/seed.ts`, `apps/web/playwright.config.ts`, `apps/web/playwright.trading.config.ts`, `.github/workflows/ci.yml`.

## Key gotchas, Measurements & Minor Findings

- **Stryker mutation score (`packages/trading-core`):** **77.71%** after P4 Task 4 (up from 76.85% in S6; threshold `break: 73`).
- **Valkey soak headroom:** At 256 MiB `maxmemory`, full `md:ticks` + `md:bars:1m` streams plateaued at 234.6 MiB (~22 MiB headroom). Increase `maxmemory` to `>= 512mb` on VPS (P8).
- **Live-only verification still pending:** `AT-S7-13` (live alias roll on `2026-12-18` after `41I1GC000` expires on `2026-12-17`) is unit-tested only; real-day roll is user-only.
- **Minor non-blocking review notes deferred:**
  - `trading-core`: `floorRatioBps` denominator safe-int guard; shared `positionUnrealizedPnl` helper.
  - `worker` / `trading-store`: multi-step `client_order_id` suffix stability on partial retries, insolvent-outside-`CONT` notification test, same-day-flip MTM DB test, `pnl === 0` / short / open-order expiry cases, shared `expireOpenOrdersOn` helper.
  - `data`: TimescaleDB range-filter optimization for `ohlcv_1m` in `futures_daily_bars`, `rest_poll.py` remove guard, `cli.py` nested DB conn cleanup.
  - `web`: `-0` normalization via `markToMarket`, post-mount live-tick & insolvent UI test.
