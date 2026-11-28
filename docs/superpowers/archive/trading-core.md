# Trading Core S5 (merged spec + plan)

**Status:** Shipped on `feat/p3-s5` (2026-11-28). Verify against `packages/trading-core/`, `packages/trading-store/`, `apps/api/src/trading/`, `apps/worker/`, `db/migrations/20270118000001..003_*.sql` before relying on it.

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
| 5 | Idempotency key `(account_id, client_order_id)` + `request_fingerprint` | Same fingerprint → 200 existing order; different → 409 `ORDER_IDEMPOTENCY_KEY_REUSED` |
| 6 | Matcher queries open orders from Postgres per bar | Partial index `orders_open_by_symbol`; eliminates missed pub/sub order events |
| 7 | MKT immediate fill via `trade:orders` | Uses `quote:{sym}.px` ±0.1% clamped to ceil/floor, capped at 10% of latest `ohlcv_1m` bar |
| 8 | ATO/ATC full quantity on first eligible bar | ATO at `bar.open`, ATC at `bar.close`, no 10% cap (BR-42) |
| 9 | Eligibility `eligible_from` | LO/MKT: `minuteStart + 60s`; ATO/ATC: `minuteStart`; bar VN date must match `trading_date` |
| 10 | `MARKET_CLOCK=live\|replay` | Replay advances `ReplayMarketClock` from every `sys:session` `ts` |
| 11 | Price limits | `reference_prices` first; else computed from prior `ohlcv_1d.close`; CW without ref → 422 `ORDER_PRICE_LIMITS_UNAVAILABLE` |
| 12 | Session gating lookup table | `BREAK`/`CLOSED` → `ORDER_SESSION_CLOSED`; phase/type mismatch → `ORDER_TYPE_PHASE_MISMATCH`; cancel allowed anytime |
| 13 | T+2 securities settlement in S5 | `SettlementTrigger` runs at start-up and on trading-date change (`settle:{accountId}:{tradingDate}`) |
| 14 | Lazy idempotent base account | `GET /api/v1/accounts` ensures one active personal base account; nil UUID system account seeded |
| 15 | Append-only ledger with purge escape hatch | `SET LOCAL gemtrade.allow_ledger_delete = 'on'` used in `purgeDeletedUsers` (BR-05) and test cleanup |
| 16 | `positions.avg_cost` | Includes buy fees, half-up to VND; sells leave unchanged |
| 17 | Host worker (`node apps/worker/dist/main.js`) | Measured RSS in replay demo: **30,864 KB** (~30.1 MB), well within 250 MB budget |
| 18–19 | Per-date rule load + JSON golden fixtures | No Python trading consumer in S5 |
| 20 | Order expiry | `CLOSED` event waits `EXPIRY_GRACE_MS = 15000`, drains stream, expires open orders for market |
| 21–22 | IO-free `trading-core` + lock order | `lock_timeout = 5s`, `paper_accounts FOR UPDATE` → `orders FOR UPDATE`; timeout → 503 |
| Execution (Task 10) | Added 13 S5 `ProblemCode` entries to `apps/web/src/auth/error-messages.ts` | `Record<ProblemCode, string>` is exhaustive in `@gemtrade/web`; required for `pnpm build` / `type-check` |

## Architecture / File map

- `packages/contracts/src/{market-rules,trading}.ts`, `market-rules/seed.json`, `fixtures/{rules,matching}/*.json`
- `db/migrations/20270118000001_market_rule_sets.sql`, `20270118000002_paper_trading.sql`, `20270118000003_ledger.sql`
- `packages/trading-core/src/` — pure domain rules, `BasePolicy`, ledger drafts, matching
- `packages/trading-store/src/` — Kysely repositories, account lock, projection updates, settlement, reconcile
- `apps/api/src/trading/` + `replay-clock.ts` + `auth/purge.ts`
- `apps/worker/src/` — `matcher` role, `bar-stream.ts`, `apply-bar-fill.ts`, `market-order.ts`, `expiry.ts`, `settlement.ts`

## Key gotchas

- **Postgres `INSERT ... ON CONFLICT DO UPDATE` pre-check:** Postgres validates `VALUES (...)` against `CHECK` constraints (`available >= 0`, `qty_pending >= 0`) *before* `ON CONFLICT` fires. `packages/trading-store/src/journal.ts` therefore runs `UPDATE` first and `INSERT` only when `numUpdatedRows === 0n`.
- **Valkey `XREADGROUP ... BLOCK 0`:** Means block *forever*, not non-blocking. `drainStream` in `apps/worker/src/matcher/bar-stream.ts` omits `BLOCK` when `blockMs <= 0`.
- **Replay clock initialization:** In `MARKET_CLOCK=replay` mode, `ReplayMarketClock` starts at epoch 0 until the first `sys:session` message arrives; ensure stale `sys:state` `phase:HOSE` is cleared before starting replay so clients wait for the replay's `CONT` event.
