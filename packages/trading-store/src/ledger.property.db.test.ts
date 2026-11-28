import { randomUUID } from "node:crypto";

import type { OrderSide, OrderType } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import {
  basePolicy,
  eligibleFromMs,
  orderRequestFingerprint,
  type RuleSet,
  SYSTEM_ACCOUNT_ID,
  type TradableInstrument,
} from "@gemtrade/trading-core";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  closeOrder,
  ensureBaseAccount,
  insertFill,
  insertOrder,
  loadRuleSet,
  lockAccount,
  lockOrder,
  postJournal,
  readBalances,
  reconcileAccount,
  recordFillOnOrder,
  settleAccount,
} from "./index.js";
import { createTestInstrument, createVerifiedTestUser, deleteTestInstruments, deleteTestUsers, TEST_DATABASE_URL } from "./test-support.js";

const DOMAIN = "ts-prop.example";
const PREFIX = "TSPR_";
const SYMBOL = `${PREFIX}FPT`;
const TRADE_DATE = "2026-11-23";
const SETTLE_DATE = "2026-11-25";
const BASE_PRICE = 42_000;
const TICK = 100;
const LOT_SIZE = 100;
const MKT_FILL_PRICE = 44_900;
const MINUTE_MS = 60_000;
const MS_PER_DAY = 86_400_000;
const ISO_DATE_LEN = 10;
const CLIENT_ID_SLICE = 12;
const PROPERTY_RUNS = 25;
const db = createDb(TEST_DATABASE_URL);
const NOW = new Date("2026-11-23T03:05:00.000Z");
const LIMITS = { ref: 44_900, ceil: 48_000, floor: 41_800 };
const FPT: TradableInstrument = { symbol: SYMBOL, kind: "stock", exchange: "HOSE", status: "listed" };

type StepOp =
  | { readonly kind: "place"; readonly side: OrderSide; readonly type: OrderType; readonly lots: number; readonly tickIndex: number }
  | { readonly kind: "fill"; readonly idx: number; readonly lots: number }
  | { readonly kind: "cancel"; readonly idx: number }
  | { readonly kind: "settle"; readonly dayOffset: number };

const stepArb: fc.Arbitrary<StepOp> = fc.oneof(
  fc.record({
    kind: fc.constant("place" as const),
    side: fc.constantFrom<OrderSide>("buy", "sell"),
    type: fc.constantFrom<OrderType>("LO", "MKT"),
    lots: fc.integer({ min: 1, max: 10 }),
    tickIndex: fc.integer({ min: 0, max: 50 }),
  }),
  fc.record({ kind: fc.constant("fill" as const), idx: fc.integer({ min: 0, max: 20 }), lots: fc.integer({ min: 1, max: 10 }) }),
  fc.record({ kind: fc.constant("cancel" as const), idx: fc.integer({ min: 0, max: 20 }) }),
  fc.record({ kind: fc.constant("settle" as const), dayOffset: fc.integer({ min: 0, max: 4 }) }),
);

async function placeInDatabase(
  accountId: string,
  rules: RuleSet,
  step: Extract<StepOp, { kind: "place" }>,
): Promise<string | null> {
  const price = BASE_PRICE + step.tickIndex * TICK;
  const quantity = step.lots * LOT_SIZE;
  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    const balances = await readBalances(trx, { accountId, symbol: SYMBOL });
    const draft = { side: step.side, type: step.type, quantity, limitPrice: step.type === "LO" ? price : null };
    const check = basePolicy.checkOrder({ draft, instrument: FPT, phase: "CONT", limits: LIMITS, rules, balances });
    if (!check.ok) return null;
    const orderId = randomUUID();
    await insertOrder(trx, {
      id: orderId,
      account_id: accountId,
      client_order_id: `c-${orderId.slice(0, CLIENT_ID_SLICE)}`,
      symbol: SYMBOL,
      market: "HOSE",
      side: step.side,
      type: step.type,
      qty: quantity,
      limit_price: draft.limitPrice,
      hold_price: check.holdPrice,
      held_cash_remaining: check.holdCash,
      request_fingerprint: orderRequestFingerprint({ symbol: SYMBOL, ...draft }),
      placed_at: NOW,
      eligible_from: new Date(eligibleFromMs({ placedAtMs: NOW.getTime(), type: step.type })),
      trading_date: TRADE_DATE,
    });
    const postings = basePolicy.holdPostings({ accountId, symbol: SYMBOL, side: step.side, quantity, holdCash: check.holdCash });
    if (postings.length > 0) {
      await postJournal(trx, {
        accountId, kind: "order_hold", refType: "order", refId: orderId,
        tradingDate: TRADE_DATE, occurredAt: NOW, idempotencyKey: `hold:${orderId}`, postings,
      });
    }
    return orderId;
  });
}

async function fillInDatabase(input: {
  accountId: string;
  targetId: string;
  rules: RuleSet;
  lots: number;
  barTs: Date;
}): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    const order = await lockOrder(trx, input.targetId);
    if (!order || (order.status !== "open" && order.status !== "partially_filled")) return;
    const fillQty = Math.min(order.qty - order.filled_qty, input.lots * LOT_SIZE);
    const fillPrice = order.limit_price ?? MKT_FILL_PRICE;
    await insertFill(trx, { order_id: order.id, bar_ts: input.barTs, qty: fillQty, price: fillPrice, fee: 0, tax: 0 });
    const outcome = basePolicy.fillPostings({
      accountId: input.accountId, symbol: SYMBOL, side: order.side as OrderSide,
      fill: { quantity: fillQty, price: fillPrice },
      order: { quantity: order.qty, filledQuantity: order.filled_qty, holdPrice: order.hold_price, heldCashRemaining: order.held_cash_remaining },
      fees: input.rules.fees, lotSize: LOT_SIZE, availableOn: SETTLE_DATE,
    });
    await postJournal(trx, {
      accountId: input.accountId, kind: "order_fill", refType: "order", refId: order.id,
      tradingDate: TRADE_DATE, occurredAt: NOW, idempotencyKey: `fill:${order.id}:${String(input.barTs.getTime())}`, postings: outcome.postings,
    });
    await recordFillOnOrder(trx, { order, quantity: fillQty, cashReleased: outcome.cashReleased, now: NOW });
  });
}

async function cancelInDatabase(accountId: string, targetId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    const order = await lockOrder(trx, targetId);
    if (!order || (order.status !== "open" && order.status !== "partially_filled")) return;
    await closeOrder(trx, { order, status: "cancelled", now: NOW });
  });
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("ledger DB property test", () => {
  it("reconcileAccount returns [] and projections remain non-negative", async () => {
    const rules = await loadRuleSet(db, TRADE_DATE);
    let runCounter = 0;

    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 12 }), async (steps) => {
        runCounter += 1;
        const userId = await createVerifiedTestUser(db, `p${String(runCounter)}@${DOMAIN}`);
        const accountId = (await ensureBaseAccount(db, { userId, now: NOW })).id;
        await db.transaction().execute(async (trx) => {
          await lockAccount(trx, accountId);
          await postJournal(trx, {
            accountId, kind: "account_open", refType: "account", refId: accountId,
            tradingDate: TRADE_DATE, occurredAt: NOW, idempotencyKey: `seed-sec:${accountId}`,
            postings: [
              { accountId, bucket: "sec.available", unit: SYMBOL, amount: 5000, availableOn: null },
              { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYMBOL, amount: -5000, availableOn: null },
            ],
          });
        });

        const openOrderIds: string[] = [];
        let fillSeq = 0;
        for (const step of steps) {
          if (step.kind === "place") {
            const placed = await placeInDatabase(accountId, rules, step);
            if (placed !== null) openOrderIds.push(placed);
          } else if (step.kind === "fill" && openOrderIds.length > 0) {
            fillSeq += 1;
            await fillInDatabase({
              accountId, targetId: openOrderIds[step.idx % openOrderIds.length]!,
              rules, lots: step.lots, barTs: new Date(NOW.getTime() + fillSeq * MINUTE_MS),
            });
          } else if (step.kind === "cancel" && openOrderIds.length > 0) {
            await cancelInDatabase(accountId, openOrderIds[step.idx % openOrderIds.length]!);
          } else if (step.kind === "settle") {
            const date = new Date(Date.parse(`${TRADE_DATE}T00:00:00.000Z`) + step.dayOffset * MS_PER_DAY)
              .toISOString()
              .slice(0, ISO_DATE_LEN);
            await settleAccount(db, { accountId, tradingDate: date, now: NOW });
          }
        }

        expect(await reconcileAccount(db, accountId)).toEqual([]);
        const cashRow = await db.selectFrom("cash_balances").select(["available", "held"]).where("account_id", "=", accountId).executeTakeFirstOrThrow();
        expect(cashRow.available).toBeGreaterThanOrEqual(0);
        expect(cashRow.held).toBeGreaterThanOrEqual(0);
      }),
      { numRuns: PROPERTY_RUNS },
    );
  });
});
