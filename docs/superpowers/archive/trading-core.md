# Trading Core S5 (merged spec + plan)

**Status:** Shipped on `feat/p3-s5` (2026-11-28). Verify against `packages/trading-core/`, `packages/trading-store/`, `apps/api/src/trading/`, `apps/worker/`, `db/migrations/20270118000001..004_*.sql` before relying on it. Review fixes (C1, I1–I8, m1–m3, m6–m9, m11, m12, m15) landed 2026-11-28, see `docs/superpowers/plans/2026-11-28-s5-review.md` §Fixes. Still open in S5: P2.0b DNSE live verification (manual runbook, needs a trading day; ATO/ATC fill timing in Ruling 8/I8 rests on its result). `SMTP_URL` default changed to `smtp://127.0.0.1:1025` (Mailpit listens on IPv4 only).

**Source files merged:** `docs/business-spec.md` §6 (F-08, F-09, BR-30…50, §6.4), `docs/technical-design.md` §1, TD-03…TD-07, TD-09, TD-13, §4.4, §6, §7, §8, `docs/architecture.md` M4, ADR-14…17, `docs/superpowers/plans/2026-11-28-p3-s5-trading-core.md`.

## Scope & Goal

- **IDs:** P3.1, P3.2, P3.3, P3.4, P3.5, P3.6a; F-08 (🟡, thiếu UI web P3.7), F-09 (🟡, danh mục + kiểm tra lệnh CW, thiếu UI); BR-30, BR-32, BR-33…46.
- **Goal:** Verified users create a 1-billion-VND base paper account and place/cancel LO, MKT, ATO, ATC orders with account-level locking and idempotency; a balanced, append-only double-entry ledger enforces holds, fills, releases, and T+2 securities settlement; `apps/worker` (`matcher`) consumes closed 1-minute bars from `md:bars:1m` and fills eligible orders idempotently.
- **T+2 settlement scope split:** Securities settlement (`sec.pending` → `sec.available` on T+2) moved from P3.6 into S5 (`packages/trading-core/src/settlement.ts`, `packages/trading-store/src/settlement.ts`, `apps/worker/src/settlement.ts`). **S6 P3.6 still owns:** Dagster EOD jobs and `POST /internal/jobs/{name}` (`settle-t2` reusing `settleDueSecurities`), corporate actions (BR-47/48), CW expiry/delisting (BR-49/50), and nightly projection-vs-ledger reconciliation.

## Decisions locked (Rulings 1–22 + execution rulings)

| Ruling | Decision | Rationale / Note |
|---|---|---|
| 1 | Order types `LO \| MKT \| ATO \| ATC` | MP/MTL/MOK/MAK map to `MKT` per TD §6 |
| 2 | Scope `MATCHING` added to `market_rule_sets` | Stores `volumeParticipationBps` (1000) and `marketSlippageBps` (10) |
| 3 | Integer bps; fee/tax per fill rounded up; buy hold per-lot bound | `qty * holdPrice + (qty/lot) * ceil(feeBps * lot * holdPrice / 10000)` prevents negative `cash.available` across partial fills |
| 4 | Rejected orders not persisted | Validation returns 422 problem+json without DB writes |
| 5 | Idempotency key `(account_id, client_order_id)` + `request_fingerprint` | Same fingerprint → 200 existing order; different → 409 `ORDER_IDEMPOTENCY_KEY_REUSED`. The lookup runs inside the account lock **before** any validation of the new request; the instrument/limits/rules context is prefetched outside the lock but its error surfaces only after the lookup (review I2) |
| 6 | Matcher queries open orders from Postgres per bar | Partial index `orders_open_by_symbol`; eliminates missed pub/sub order events |
| 7 | MKT immediate fill via `trade:orders` | Uses `quote:{sym}.px` ±0.1% clamped to ceil/floor, capped at 10% of latest `ohlcv_1m` bar |
| 8 | ATO/ATC full quantity on first eligible bar | ATO at `bar.open`, ATC at `bar.close`, no 10% cap (BR-42); the price is clamped into `[floor, ceil]`, so a buy never fills above its hold price (ceiling); `basePolicy` throws `FillAboveHoldPriceError` instead of posting a negative refund (review I3). ATO is further limited by I8 |
| 9 | Eligibility `eligible_from` | LO/MKT: `minuteStart + 60s`; ATO/ATC: `minuteStart`; bar VN date must match `trading_date` |
| 10 | `MARKET_CLOCK=live\|replay` | Replay advances `ReplayMarketClock` from every `sys:session` `ts` |
| 11 | Price limits | `reference_prices` first; else computed from prior `ohlcv_1d.close`; CW without ref → 422 `ORDER_PRICE_LIMITS_UNAVAILABLE` |
| 12 | Session gating lookup table | `BREAK`/`CLOSED` → `ORDER_SESSION_CLOSED`; phase/type mismatch → `ORDER_TYPE_PHASE_MISMATCH`; cancel allowed anytime |
| 13 | T+2 securities settlement in S5 | `SettlementTrigger` runs at start-up and on trading-date change (`settle:{accountId}:{tradingDate}`) |
| 14 | Lazy idempotent base account | `GET /api/v1/accounts` ensures one active personal base account; nil UUID system account seeded |
| 15 | Append-only ledger with purge escape hatch | `SET LOCAL gemtrade.allow_ledger_delete = 'on'` used in `purgeDeletedUsers` (BR-05) and test cleanup |
| 16 | `positions.avg_cost` | Includes buy fees, half-up to VND; sells leave unchanged |
| 17 | Host worker (`node apps/worker/dist/main.js`) | Re-measured 2026-11-28 (review m15): Node 24.22.1, `MARKET_CLOCK=replay`, `gemtrade_test`, Valkey db 14, all 226 FPT 2026-11-23 bars XADDed to `md:bars:1m` and consumed (`entries-read 226`, `pending 0`). `ps -o rss=` sampled every 2 s: **90,640 KB** right after start (peak), ~70.3 MB while processing, ~47.5 MB afterwards (macOS compresses pages, so `ps` undercounts); `footprint -p` steady **57–59 MB**. Well within the 250 MB budget. The earlier 30,864 KB figure was an undercounted `ps` RSS sample |
| 18–19 | Per-date rule load + JSON golden fixtures | No Python trading consumer in S5 |
| 20 | Order expiry | `CLOSED` event waits `EXPIRY_GRACE_MS = 15000` on a timer (not inside the serial task queue, review m7), drains stream, expires open orders for market |
| 21–22 | IO-free `trading-core` + lock order | `lock_timeout = 5s`, `paper_accounts FOR UPDATE` → `orders FOR UPDATE`; timeout → 503 |
| I8 (2026-11-28) | Unfilled ATO orders lapse when the market leaves the ATO phase | User ruling from the review. An ATO order fills only on the 09:15 VN bar, which carries HOSE's opening-auction prints (DNSE stamps them 09:15:01, so the bar that starts at the CONT boundary is the auction bar). It never fills on a continuous-session bar. It expires with its hold released on (a) the first bar of its symbol that starts after 09:15, or (b) a `session` `CONT` event for its market, handled after `AUCTION_SETTLE_MS` = 60 s + 15 s so the 09:15 bar has closed and been drained. `packages/trading-core/src/auction.ts`, `apps/worker/src/matcher/apply-bar-fill.ts`, `apps/worker/src/matcher/matcher.ts`. ATC unchanged (expires at `CLOSED`) |
| Review C1/I4/I5 (2026-11-28) | Worker liveness | The rule-set memo evicts rejected loads (`rules-memo.ts`). Only transient errors (`retryable.ts`) leave a bar entry un-acked. A deterministic error on one order is logged and that order is skipped for the bar; after 3 failures it is quarantined until restart (`order-failures.ts`). Entries are acked one by one. Malformed pub/sub, quote and trimmed-stream payloads are logged and skipped. The settlement interval catches its rejections |
| Review I7 (2026-11-28) | Settlement coalescing | A call that arrives during an in-flight run waits for it, then re-checks its own trading date and runs again if the date moved |
| Review m2/m3/m9 (2026-11-28) | Store hardening | Cancel locks the order with `account_id` in the `WHERE` (`lockAccountOrder`). `reconcileAccount` also checks open-order holds against `cash.held` / `sec.held`. New index `ledger_journals_account` (`20270118000004`) |
| Execution (Task 10) | Added 13 S5 `ProblemCode` entries to `apps/web/src/auth/error-messages.ts` | `Record<ProblemCode, string>` is exhaustive in `@gemtrade/web`; required for `pnpm build` / `type-check` |

## Architecture / File map

- `packages/contracts/src/{market-rules,trading}.ts`, `market-rules/seed.json`, `fixtures/{rules,matching}/*.json`
- `db/migrations/20270118000001_market_rule_sets.sql`, `20270118000002_paper_trading.sql`, `20270118000003_ledger.sql`, `20270118000004_ledger_journals_account_index.sql`
- `packages/trading-core/src/` — pure domain rules, `BasePolicy`, ledger drafts, matching
- `packages/trading-store/src/` — Kysely repositories, account lock, projection updates, settlement, reconcile
- `apps/api/src/trading/` + `replay-clock.ts` + `auth/purge.ts`
- `apps/worker/src/` — `matcher` role: `matcher/{matcher,bar-stream,apply-bar-fill,market-order,expiry,retryable,order-failures}.ts`, `settlement.ts`, `settlement-timer.ts`, `rules-memo.ts`, `safe-json.ts`
- `packages/trading-core/src/auction.ts` — ATO auction-bar boundary (ruling I8)

## Key gotchas

- **Postgres `INSERT ... ON CONFLICT DO UPDATE` pre-check:** Postgres validates `VALUES (...)` against `CHECK` constraints (`available >= 0`, `qty_pending >= 0`) *before* `ON CONFLICT` fires. `packages/trading-store/src/journal.ts` therefore runs `UPDATE` first and `INSERT` only when `numUpdatedRows === 0n`.
- **Valkey `XREADGROUP ... BLOCK 0`:** Means block *forever*, not non-blocking. `drainStream` (in `apps/worker/src/matcher/matcher.ts`) reads with `blockMs: 0`, and `readBarBatch` in `apps/worker/src/matcher/bar-stream.ts` omits `BLOCK` when `blockMs <= 0`.
- **Replay clock initialization:** In `MARKET_CLOCK=replay` mode, `ReplayMarketClock` starts at epoch 0 until the first `sys:session` message arrives; ensure stale `sys:state` `phase:HOSE` is cleared before starting replay so clients wait for the replay's `CONT` event.
- **Trimmed pending entries:** after `MAXLEN ~` trimming, `XREADGROUP ... 0` returns `[id, null]` for a pending id whose entry is gone. `parseBarEntry` treats `null` fields as "no bar" and the entry is acked. Without that the worker crash-loops on `fields.length`.
- **Consumer group offset in tests:** `ensureBarGroup` creates the group at `$`, so a test that XADDs bars before starting the matcher must create its group at `0` first. Otherwise the bars are never read and the test passes or fails for the wrong reason.
- **ATO auction bar = the bar that starts at the CONT boundary.** The CONT session event (09:15:00) arrives before the ATO prints (09:15:01.5). Expiring ATO orders right on the event would expire them before their only fill, which is why the CONT path waits `AUCTION_SETTLE_MS`.
