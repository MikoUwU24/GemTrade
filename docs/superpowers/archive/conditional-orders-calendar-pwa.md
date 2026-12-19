# Conditional Orders, Event Calendar & PWA (merged spec + plan)

**Status:** Built on `feat/s11` (2026-12-10); merged to `main` via PR #37 (merge `01ac053`, 2026-12-10, all five CI jobs green); amended on `feat/futures-conditional` (2026-12-15, rebased onto `main` `6e342d9` on 2026-12-19 after PR #44; review fix `1edb892` makes reduce-only subtract closes already open; pushed for PR on 2026-12-19) to add VN30 futures conditional orders. `F-26` ✅ (base and derivatives accounts; international stays out of scope), `F-24` ✅, `F-28` 🟡 (PWA part only; the rest of F-28 completed in S14). `BR-128`, `BR-129`, `BR-135…139`, `BR-145` ✅. Production-like check: E2E through a local Caddy `edge` profile passed; whole-stack RAM measured (see Numbers). Verify against `packages/trading-core/src/conditional.ts`, `packages/trading-store/src/{conditional-orders,place-base-order,place-futures-order}.ts`, `apps/worker/src/matcher/{matcher,conditional-trigger}.ts`, `apps/api/src/trading/{conditional-orders,place-order,replace-conditional}.ts`, `apps/api/src/calendar/`, `apps/web/public/sw.js` and `infra/Caddyfile` before relying on it.

## Drift since first write

### 2026-12-15 · futures conditionals (`feat/futures-conditional`)

Absorbs `docs/superpowers/specs/2026-12-15-futures-conditional-design.md` and `docs/superpowers/plans/2026-12-15-futures-conditional.md` (IDs: `F-26`, `F-21`, `BR-116`, `BR-135…139`, `BR-36`, `BR-37`, `BR-38`, `BR-52`, `BR-53`). Supersedes R2 by opening conditional orders to VN30 futures (`derivatives` accounts) without adding a second table — extending `conditional_orders` so the existing exactly-once claim, OCO cancel, expiry job, orphan sweep, and replace routes all apply unchanged.

#### Rulings (FR1–FR4)

| # | Ruling | Status |
|---|---|---|
| FR1 | **Scope.** Derivatives accounts support standalone conditional orders (stop-loss, take-profit, OCO) closing an open position (long → `sell`, short → `buy`) and attached exits on futures orders of **either** side (exit `side` opposite to parent). Base accounts keep R3 (exits on buy orders only). International accounts keep `422 CONDITIONAL_ACCOUNT_KIND`. | Shipped (`c1c1627`, `51858de`, `bb790e2`, `e52cb63`, `1c9c70d`, `045715d`, `c49e88e`, `5039897`, `662ddd8`) |
| FR2 | **Reduce-only.** At trigger, quantity sent is `min(conditional qty, |netQuantity| - pendingCloseQuantity)` when `closingSide(netQuantity) === side` (`reduceOnlyQuantity`). `pendingCloseQuantity` is the unfilled quantity of open DERIVATIVES orders on the same symbol and closing side (`sumOpenFuturesOrderQuantity`, read after `lockFuturesPosition`), so two standalone stops, or a stop plus a resting manual close, cannot together flip the position. Never opens or flips a position; if flat, flipped or nothing is left to close, rejects with `CONDITIONAL_POSITION_CLOSED` and emits `conditional_rejected`. | Shipped (`c1c1627`, `51858de`, `1c9c70d`, `0cbb493`, `1edb892`) |
| FR3 | **Expiry.** Stored on the real contract (aliases like `VN30F1M` resolved via `resolveFuturesAlias` first). `expires_on = min(30 trading sessions, contract.lastTradingDate)` (`futuresConditionalExpiryDate`). Never rolls to the next contract. | Shipped (`bb790e2`, `e52cb63`) |
| FR4 | **Drag-to-reprice on derivatives.** Unfilled open futures LO and active futures conditional trigger lines can be dragged and repriced (see `chart-overlays-journal.md` Drift). | Shipped (`d412e0c`, `ac5f182`, `b8eb6b4`, `c49e88e`, `5039897`); E2E futures drag cut per Cut Order 1 |

#### Key changes & implementation rulings

- **DB & contracts (`51858de`):** migration `db/migrations/20270616000001_conditional_orders_side.sql` widens `conditional_orders_side_check` to `CHECK (side IN ('buy', 'sell'))` (default `'sell'`). `conditionalOrderSchema` gains `side: orderSideSchema` (create body still derives `side` server-side). New problem code `CONDITIONAL_POSITION_CLOSED`.
- **Pure rules (`c1c1627`):** `packages/trading-core/src/conditional.ts` updates `isConditionalTriggered`, `checkConditionalLegs`, and `validateConditionalDraft` (reading `rules.futures.tickSizes` for `kind === "future"`) to take `side`, and adds `closingSide` and `reduceOnlyQuantity`. `@gemtrade/trading-core` Stryker mutation score at `662ddd8`: **81.66%** (`conditional.ts` **91.47%**, break threshold 73).
- **Shared futures placement (`d412e0c`):** `placeFuturesOrderInTx` (`packages/trading-store/src/place-futures-order.ts`, `FuturesOrderContext`, `seedTestFuturesPosition`) mirrors R8's `placeBaseOrderInTx` so API placement (`apps/api/src/trading/place-futures-order.ts`), `replace-order.ts`, and worker `conditional-trigger.ts` share one order-check + insert path. `LoadedInstrument` (`packages/trading-store/src/instruments.ts`) adds `priceScale`.
- **API (`bb790e2`, `e52cb63`, `ac5f182`, `b8eb6b4`):** `assertConditionalAccount` accepts `base` and `derivatives`; `loadFuturesTarget` locks futures position, derives `side`, checks `quantity <= |netQuantity|` (lot size 1, no board-lot check), and computes `futuresConditionalExpiryDate`. `assertExitsAllowed` / `insertAttachedExits` / `exitsExpiryFor` support exits on futures buy & sell. `conditional-routes.db.test.ts` updated the superseded R2 `CONDITIONAL_ACCOUNT_KIND` case from `derivatives` to `international` (all base assertions untouched).
- **Matcher & notifications (`1c9c70d`, `5039897`, `662ddd8`):** `conditionalMarketOf` (`apps/worker/src/matcher/matcher.ts`) routes `future` bars to `DERIVATIVES` on `isContinuousBar` (evaluating conditionals after fills and before `context.marks.update` + `runRiskCheck`; `INDEX` stays skipped). `attemptFuturesTrigger` in `conditional-trigger.ts` runs `reduceOnlyQuantity` and calls `placeFuturesOrderInTx` with `FuturesMarkBook` marks. `conditional_triggered`/`conditional_rejected` payloads include `side` and `priceScale` (formatted in `apps/web/src/notifications/notification-text.ts` and `apps/worker/src/notifier/email-templates.ts`).
- **Liquidation pre-cancel (`0cbb493`, `BR-54`, `FR2`):** `cancelOpenUserFuturesOrders` (`packages/trading-store/src/futures.ts`) cancels open derivatives orders of both `origin = 'user'` and `origin = 'conditional'` (`CANCELLABLE_LIQUIDATION_ORIGINS`) before `planLiquidation` runs in `liquidateLockedAccount` (`apps/worker/src/risk/liquidate.ts`), preventing resting or freshly triggered conditional orders from double-closing/flipping positions or remaining open on frozen insolvent accounts (regression test in `apps/worker/src/risk/risk-check.db.test.ts`).
- **Web (`045715d`, `c49e88e`, `5039897`):** `ConditionalOrderForm` takes `side` ("Mua đóng vị thế" / "Bán đóng vị thế") and `DerivativesPanel` renders `ProtectButton`; `OrderForm` enables `ExitsFields` on derivatives buy & sell; `/trade` (`conditionalTabFor`) enables the `"Lệnh điều kiện"` tab for `derivatives` (`TradePage.test.tsx` updated from R2 hidden assertion); `ConditionalOrdersPanel` adds a `Chiều` column and formats futures prices via `createScaledPriceFormatter`; `conditionalSubmitErrorMessage` provides side-aware `CONDITIONAL_OCO_ORDER` copy.

#### RED proofs (FRF1–FRF7)

| RF | What was broken on purpose | Failing test | Commit |
|---|---|---|---|
| FRF1 | `isConditionalTriggered` ignored `side` | `packages/trading-core/src/conditional.golden.test.ts` (short stop on `high`) | `c1c1627` |
| FRF2 | `reduceOnlyQuantity` returned `quantity` when flipped; review fix: ignoring open closes (`pendingCloseQuantity: 0`) | `packages/trading-core/src/conditional.property.test.ts` and `apps/worker/src/matcher/conditional-futures.db.test.ts` (flipped position rejects `CONDITIONAL_POSITION_CLOSED`; "reduce-only against closes already open": two stops on a long of 2 give one close of 2, a resting manual sell of 1 trims the stop to 1) | `c1c1627`, `1c9c70d`, `1edb892` |
| FRF3 | Futures trigger skipped `isContinuousBar` | `apps/worker/src/matcher/conditional-futures.db.test.ts` (ATC futures bar) | `1c9c70d` |
| FRF4 | `futuresConditionalExpiryDate` ignored `lastTradingDate` | `apps/api/src/trading/conditional-routes.db.test.ts` | `bb790e2` |
| FRF5 | `replace-order` dropped the margin check on derivatives | `apps/api/src/trading/replace.db.test.ts` (insufficient margin keeps old order) | `ac5f182` |
| FRF6 | OCO order check not reversed for `side = "buy"` | `packages/trading-core/src/conditional.golden.test.ts` and `apps/web/src/trading/ConditionalOrderForm.test.tsx` | `c1c1627`, `045715d` |
| FRF7 | — (guard): existing API DB suites stay green with 0 edits after extracting `placeFuturesOrderInTx` | `apps/api/src/trading/{derivatives,futures-alias,routes,replace}.db.test.ts` | `d412e0c` |

**Source files merged:**
- `docs/superpowers/specs/2026-12-10-s11-conditional-calendar-pwa-design.md` (Rulings R1–R9)
- `docs/superpowers/plans/2026-12-10-s11-conditional-calendar-pwa.md` (Tasks 1–21, RED proofs RF1–RF12)

## Scope & Goal

1. **Conditional orders (`F-26`, `BR-135…139`):** stop-loss, take-profit and OCO pairs on held base positions, plus exits attached to a buy. Stored server side, no hold until triggered; the matcher triggers them on continuous-session 1m bars exactly once; they expire after 30 trading sessions; 50 active per account.
2. **Event calendar (`F-24`, `BR-128`, `BR-129`):** `GET /calendar/events` over synced corporate actions, CW and futures dates and holidays; `/calendar` month/week view with `all` / `watchlist` / `holdings` scopes; one-session-ahead reminders for held instruments (in-app always, external channels opt-in).
3. **PWA (`F-28` PWA part, `BR-145`):** manifest and icons, service worker with an offline page that never caches `/api` or `/ws`, install button, order entry blocked while offline.
4. **Production-like check (sprint-plan rule from S11):** Caddy `edge` Compose profile with E2E through the proxy (Secure cookie, WS upgrade, per-client-IP rate limits, HTTPS service worker) and a whole-stack RAM check against the 8 GB VPS budget (ADR-20).

## Decisions locked

| # | Ruling | Status |
|---|---|---|
| R1 | Trigger on touch: stop-loss when `bar.low <= trigger`, take-profit when `bar.high >= trigger` (`isConditionalTriggered`). | Shipped (extended 2026-12-15 by FR1: mirrored for `side = 'buy'`) |
| R2 | Base accounts only (including competition base accounts); futures deferred. API answers `422 CONDITIONAL_ACCOUNT_KIND`; the matcher skips `future` and `INDEX` instruments. | **Superseded 2026-12-15 by FR1** (`derivatives` accepted; `international` keeps `422 CONDITIONAL_ACCOUNT_KIND`; matcher evaluates `future` on `DERIVATIVES`, still skips `INDEX`; `F-26` ✅) |
| R3 | Attached exits reference the parent buy (`parent_order_id`), wait until `parent.filled_qty > 0`, trigger `min(qty, filled_qty)`; a parent that ends unfilled cancels them (`parent_unfilled`) in the matcher or the nightly job. Exits are accepted on base **buy** orders only. | Shipped (kept for base; FR1 adds exits on futures buy & sell) |
| R4 | One spec, one plan, one branch; cut order install button → external reminder templates → week view. | Nothing cut |
| R5 | Compose profile `edge` with Caddy, reused by P8.4. | Shipped (`caddy:2.8.4-alpine`, `127.0.0.1:8443`) |
| R6 | BR-139 deferral: shares covered only by T+2 pending keep the conditional `active`; a shortfall settlement cannot cover triggers and rejects (`settlementGate`). | Shipped |
| R7 | DB-driven per-bar evaluation in the matcher through the partial index `conditional_orders_active_by_symbol`. | Shipped |
| R8 | Base-order placement moved into `@gemtrade/trading-store` (`placeBaseOrderInTx`, `checkAccountCanTrade` in `place-base-order.ts`), shared by API and matcher. | Shipped; RF8 api trading suite unchanged and green |
| R9 | Reminders for ex-dates of held stocks/ETFs and CW last trading days only; category `calendar` default off on email/Telegram/Web Push. | Shipped |

Implementation rulings (cost if wrong in brackets):

- `PhaseTimeline` falls back to the HOSE timeline for a market with no events of its own; transitions are floored to the minute and capped at 16 per market; the seed reads `sys:state` `phase:<market>` as `{phase, ts}` and skips the date check in replay mode. (HNX bars 09:00–09:15 are skipped, never triggered on doubt.)
- The `cond-` client-order-id prefix is reserved with a zod refine (pydantic has no lookahead), so the generated JSON Schema does not carry it. (Python never places user orders.)
- A rejection also cancels the OCO sibling. (The user must re-place the other leg.)
- `conditional_*` notifications use `dedupe_key = cond:{id}`; `calendar_event` notifications use no dedupe key, `calendar_reminders_sent` is the only guard so RF10 can fail when it is removed.
- The 50-active cap is counted after locking the account row (RF6). Board lots are checked when a conditional is created (`assertBoardLot`, `422 ORDER_QUANTITY_LOT_INVALID`; the web form shows "Khối lượng phải là bội số của 100."). Attached exits inherit the lot-checked parent quantity, and partial fills are whole lots, so `min(qty, filled_qty)` stays a lot multiple. A retried buy whose exits differ from the stored ones answers `409 ORDER_IDEMPOTENCY_KEY_REUSED`; the web ticket key includes the exits.
- `addTradingSessions` walks weekdays and `trading_calendar` holidays like `loadSettlementDate`; a missing holiday row makes expiry one session early.
- `send.ts` re-checks default-off categories at send time, so a revert to default stops queued external deliveries.
- Reminder copy is "Lịch sự kiện dd/mm/yyyy: <title>", not "Ngày mai …", because the next session is often not tomorrow. Titles are shared by API and worker (`packages/trading-store/src/calendar-titles.ts`).
- Calendar: range check in the route (`422 CALENDAR_RANGE_INVALID`); `watchlist`/`holdings` scopes need a session (`requireAuth`); the month grid is always six weeks; week view uses a `week` URL param.
- Web: the conditional list is an `extraTab` of `OrderBook`; cancel is confirmed inline; the position action sits under the symbol so P&L stays the last cell; default quantity = available + pending.
- PWA: the service worker is network-first for every same-origin non-API GET (cache only as offline fallback) instead of cache-first `/assets/*`; this makes the `/api` guard load-bearing so RF11 can fail. `use-push.ts` registers through the same `registerServiceWorker`. `useOnline` follows browser connectivity only (orders go over HTTP; the socket flips closed/connecting on every retry). Icons were drawn by a stdlib-only script (no logo existed).
- Edge: Caddy binds `127.0.0.1:8443`; the edge config sets a wide local `TRUST_PROXY` (127.0.0.1, ::1 and private ranges, test only); the test browser pins the SPKI of the certificate Caddy serves, because service workers reject an untrusted certificate even with `ignoreHTTPSErrors` and pinning the root key does not work in Chromium.

## Architecture / File Map

- **DB:** `db/migrations/20270510000001_conditional_orders.sql` (`conditional_orders`, `orders.origin` + `'conditional'`), `20270510000002_notifications_s11.sql` (types `conditional_triggered`, `conditional_rejected`, `calendar_event`; category `calendar`), `20270510000003_calendar_reminders.sql` (`calendar_reminders_sent`, `PK (user_id, event_key)`).
- **Contracts:** `packages/contracts/src/conditional-orders.ts`, `calendar.ts`; `trading.ts` (`CONDITIONAL_CLIENT_ORDER_PREFIX`, `orderExitsSchema`, `exitConditionalOrderIds`); `internal-jobs.ts` (`expire-conditional-orders`, `calendar-reminders`); `market.ts` (`CONDITIONAL_*`, `CALENDAR_RANGE_INVALID`); `notifications.ts`.
- **Core / store:** `packages/trading-core/src/conditional.ts`; `packages/trading-store/src/{conditional-orders,place-base-order,session-count,calendar-titles}.ts`; `accounts.ts` cancels conditionals on reset (`account_reset`); `packages/notification-store/src/settings.ts` (`isDefaultOffCategory`).
- **Worker:** `apps/worker/src/matcher/{conditional-trigger,phase-timeline}.ts` wired in `matcher.ts`; EOD jobs `apps/worker/src/eod/{expire-conditional,calendar-reminders}.ts`; notifier templates and default-off check in `apps/worker/src/notifier/{email-templates,send}.ts`.
- **Dagster:** assets `trading_conditional_expiry` (after `trading_ledger_reconcile`) and `trading_calendar_reminders` (after `trading_calendar` and `trading_ledger_reconcile`) in `data/src/gemtrade_data/orchestration/assets.py`.
- **API:** `apps/api/src/trading/{conditional-orders,conditional-routes}.ts`, attached exits in `place-order.ts` (`insertAttachedExits`), `apps/api/src/calendar/{queries,routes}.ts`.
- **Web:** `apps/web/src/trading/{ConditionalOrderForm,ConditionalOrdersPanel,conditional-form,conditional-api}.ts(x)`, `OrderForm.tsx` (attached exits, offline gate), `PortfolioPanel.tsx`; `apps/web/src/pages/calendar/`; `apps/web/src/pwa/`; `apps/web/public/{sw.js,manifest.webmanifest,offline.html,icons/}`.
- **Edge / ops:** `infra/Caddyfile`, `caddy` service in `infra/docker-compose.yml` (profile `edge`), `apps/web/playwright.{edge,pwa}.config.ts`, root scripts `e2e:edge`, `ops:ram-check` (`scripts/ops/ram-check.mjs`).

## RED proofs (RF1–RF12)

| RF | What was broken on purpose | Failing test |
|---|---|---|
| RF1 | (a) claim without `status = 'active'`; (b) random client order id instead of `cond-{id}` | `apps/worker/src/matcher/conditional.db.test.ts` (second trigger) |
| RF2 | `isContinuousBar` replaced by "phase known" | `conditional.db.test.ts` (auction, `BREAK`, `ATC` cases) |
| RF3 | settlement gate disabled | `conditional.db.test.ts` (pending shares consumed) |
| RF4 | OCO sibling cancel removed | `conditional.db.test.ts` |
| RF5 | parent ignored | `conditional.db.test.ts` |
| RF6 | 50-cap counted before the account lock | `apps/api/src/trading/conditional-routes.db.test.ts` (5 concurrent → 5×201) |
| RF7 | holiday moved to a Saturday in session counting; expiry `<` turned into `<=` | `packages/trading-store/src/conditional-store.db.test.ts`, `apps/worker/src/eod/expire-conditional.db.test.ts` |
| RF8 | — (guard): api trading suite stays green with unchanged assertions after R8 | `apps/api/src/trading/*.db.test.ts` (73 tests) |
| RF9 | ceiling lifted in the trigger context | `conditional.db.test.ts` (`ORDER_PRICE_OUT_OF_BAND` case) |
| RF10 | reminder marker conflict turned into an update | `apps/worker/src/eod/calendar-reminders.db.test.ts` (rerun sends 2 more) |
| RF11 | `/api` guard removed from `sw.js`; online check removed from `OrderForm` | `apps/web/e2e/pwa.spec.ts` (offline fetch answered 200 from cache); `OrderForm.test.tsx` + `trading.spec.ts` (submit stays enabled) |
| RF12 | both clients sent the same `X-Test-Client-IP` | `apps/web/e2e/edge.spec.ts` (B got 429) |

## Numbers

Whole-stack RAM (`pnpm ops:ram-check -- --minutes 10 --interval-seconds 15`, 2026-12-10, Docker Desktop on Windows 11). Profiles `realtime`, `batch`, `monitoring` and `edge` in project `gemtrade`; the ingestor replays a synthetic FPT parquet at ×10 (36,000 ticks, `--standby none`, no DNSE access); api and worker run from `dist` on the host; the web is the built `dist` served by Caddy. 32 samples, per-service maximum:

| Service | Peak |
|---|---|
| dagster-daemon | 0.55 GiB |
| dagster-webserver | 0.33 GiB |
| ingestor | 0.27 GiB |
| archiver | 0.22 GiB |
| processor | 0.16 GiB |
| backtest-worker | 0.16 GiB |
| api (host) | 0.12 GiB |
| uptime-kuma | 0.12 GiB |
| worker (host) | 0.12 GiB |
| postgres | 0.09 GiB |
| grafana | 0.08 GiB |
| mailpit | 0.04 GiB |
| prometheus | 0.03 GiB |
| caddy | 0.01 GiB |
| valkey | 0.01 GiB |
| **Peak total** | **2.26 GiB of 8.00 GiB** |

Caveats: one symbol only, so this is a floor and not a load test (P8.6 in S18); Docker Desktop's `docker stats` excludes page cache, and Postgres `shared_buffers` barely filled. The remaining ~5.7 GiB covers both.

E2E through the proxy (`pnpm e2e:edge`): 7/7. The run covers `edge.spec.ts` (Secure/HttpOnly `gt_session`, `wss` snapshot, per-client-IP AUTH limit RF12, HTTPS service worker) and `pwa.spec.ts`. The trading, conditional and calendar specs still run on the Vite dev stack, because they need the matcher worker and replay control.

## Key Gotchas

- Replay clocks only move forward: `calendar.spec.ts` (09:20) → `conditional.spec.ts` (09:30) → `trading.spec.ts` (10:05) share one worker in `playwright.trading.config.ts`; a new spec must pick a time between or after them. Do not `DEL md:bars:1m` in a spec: the worker's consumer group lives on it.
- `playwright.pwa.config.ts` builds `apps/web/dist`; the edge profile serves that same folder. Rebuild after editing `public/sw.js` (an RF11 RED build left in `dist` made the edge RF11 test fail until rebuilt).
- `pnpm e2e:edge` needs Docker; it starts `gemtrade-caddy-1` and leaves it running. Stop it with `docker compose -p gemtrade -f infra/docker-compose.yml --profile edge stop caddy`.
- The Caddyfile line mapping `X-Test-Client-IP` to `CF-Connecting-IP` is for local tests only; production must pass Cloudflare's header instead (P8.4).
- Matcher known deviation: a 14:29 bar processed after the ATC event can still count as `CONT` because the phase is looked up by bar start time.
- Windows tooling: `pnpm contracts:check` and `pnpm knip:check` need a POSIX shell; `pnpm db:codegen` breaks on cmd quoting. CI (Linux) runs the real checks.

## Deferred

- Conditional orders on `international` accounts (out of scope of FR1).
- `db/schema.sql` was not regenerated (stale since S6, as in S7–S15).
- Live Telegram / real Web Push delivery of `calendar_event` and `conditional_*` untested (same as F-13).
