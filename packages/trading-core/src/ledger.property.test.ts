import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { BASE_INITIAL_CASH, marketRulesSeedSchema, type OrderSide, type OrderType } from "@gemtrade/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  basePolicy,
  buildRuleSet,
  dueSettlementLots,
  isBalanced,
  openingPostings,
  type PendingLot,
  type PostingDraft,
  settlementDate,
  SYSTEM_ACCOUNT_ID,
  type TradableInstrument,
} from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const SEED_PATH = resolve(CONTRACTS_DIR, "market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
const rules = buildRuleSet(seed, "2026-11-23");

const USER_ACCOUNT = "11111111-1111-1111-1111-111111111111";
const FPT: TradableInstrument = { symbol: "FPT", kind: "stock", exchange: "HOSE", status: "listed" };
const LIMITS = { ref: 44_900, ceil: 48_000, floor: 41_800 };
const INITIAL_SHARES = 10_000;
const LOT_SIZE = 100;
const MIN_PRICE = 41_800;
const MAX_PRICE = 48_000;
const TICK = 50;
const MAX_LOTS = 50;
const PROPERTY_RUNS = 300;
const FIRST_TRADE_DATE = "2026-11-23";
const MS_PER_DAY = 86_400_000;
const ISO_DATE_LENGTH = 10;

interface SimOrder {
  readonly side: OrderSide;
  readonly type: OrderType;
  readonly quantity: number;
  filledQuantity: number;
  readonly limitPrice: number | null;
  readonly holdPrice: number | null;
  heldCashRemaining: number;
  closed: boolean;
}

interface SimState {
  readonly projection: Map<string, number>;
  readonly pendingLots: Map<string, number>;
  readonly journals: (readonly PostingDraft[])[];
  readonly orders: SimOrder[];
}

type StepOp =
  | { readonly kind: "place"; readonly side: OrderSide; readonly type: OrderType; readonly lots: number; readonly tickIndex: number }
  | { readonly kind: "fill"; readonly orderIdx: number; readonly lots: number; readonly tickIndex: number }
  | { readonly kind: "cancel"; readonly orderIdx: number }
  | { readonly kind: "settle"; readonly dayOffset: number };

const stepArb: fc.Arbitrary<StepOp> = fc.oneof(
  fc.record({
    kind: fc.constant("place" as const),
    side: fc.constantFrom<OrderSide>("buy", "sell"),
    type: fc.constantFrom<OrderType>("LO", "MKT"),
    lots: fc.integer({ min: 1, max: MAX_LOTS }),
    tickIndex: fc.integer({ min: 0, max: (MAX_PRICE - MIN_PRICE) / TICK }),
  }),
  fc.record({
    kind: fc.constant("fill" as const),
    orderIdx: fc.integer({ min: 0, max: 100 }),
    lots: fc.integer({ min: 1, max: MAX_LOTS }),
    tickIndex: fc.integer({ min: 0, max: (MAX_PRICE - MIN_PRICE) / TICK }),
  }),
  fc.record({ kind: fc.constant("cancel" as const), orderIdx: fc.integer({ min: 0, max: 100 }) }),
  fc.record({ kind: fc.constant("settle" as const), dayOffset: fc.integer({ min: 0, max: 5 }) }),
);

function addDays(dateString: string, offset: number): string {
  return new Date(Date.parse(`${dateString}T00:00:00.000Z`) + offset * MS_PER_DAY)
    .toISOString()
    .slice(0, ISO_DATE_LENGTH);
}

function getValue(projection: Map<string, number>, key: string): number {
  return projection.get(key) ?? 0;
}

function recordPostings(state: SimState, postings: readonly PostingDraft[]): void {
  if (postings.length === 0) return;
  state.journals.push(postings);
  for (const posting of postings) {
    const key = `${posting.accountId}|${posting.bucket}|${posting.unit}`;
    state.projection.set(key, (state.projection.get(key) ?? 0) + posting.amount);
    if (posting.accountId === USER_ACCOUNT && posting.bucket === "sec.pending" && posting.availableOn !== null) {
      const lotKey = `${posting.unit}|${posting.availableOn}`;
      state.pendingLots.set(lotKey, (state.pendingLots.get(lotKey) ?? 0) + posting.amount);
    }
  }
}

function applyPlace(state: SimState, step: Extract<StepOp, { kind: "place" }>, price: number): void {
  const cashAvailable = getValue(state.projection, `${USER_ACCOUNT}|cash.available|VND`);
  const positionAvailable = getValue(state.projection, `${USER_ACCOUNT}|sec.available|FPT`);
  const quantity = step.lots * LOT_SIZE;
  const check = basePolicy.checkOrder({
    draft: { side: step.side, type: step.type, quantity, limitPrice: step.type === "LO" ? price : null },
    instrument: FPT,
    phase: "CONT",
    limits: LIMITS,
    rules,
    balances: { cashAvailable, positionAvailable },
  });
  if (!check.ok) return;
  if (step.side === "sell") expect(quantity).toBeLessThanOrEqual(positionAvailable);
  recordPostings(state, basePolicy.holdPostings({
    accountId: USER_ACCOUNT, symbol: "FPT", side: step.side, quantity, holdCash: check.holdCash,
  }));
  state.orders.push({
    side: step.side, type: step.type, quantity, filledQuantity: 0,
    limitPrice: step.type === "LO" ? price : null, holdPrice: check.holdPrice, heldCashRemaining: check.holdCash, closed: false,
  });
}

function applyFill(state: SimState, step: Extract<StepOp, { kind: "fill" }>, price: number): void {
  const openOrders = state.orders.filter((order) => !order.closed && order.filledQuantity < order.quantity);
  if (openOrders.length === 0) return;
  const order = openOrders[step.orderIdx % openOrders.length]!;
  const fillQuantity = Math.min(order.quantity - order.filledQuantity, step.lots * LOT_SIZE);
  const availableOn = settlementDate({
    tradeDate: FIRST_TRADE_DATE, days: rules.exchanges.HOSE.settlementDays, nonTradingDates: new Set(),
  });
  const outcome = basePolicy.fillPostings({
    accountId: USER_ACCOUNT, symbol: "FPT", side: order.side,
    fill: { quantity: fillQuantity, price: order.type === "LO" ? order.limitPrice! : price },
    order: { quantity: order.quantity, filledQuantity: order.filledQuantity, holdPrice: order.holdPrice, heldCashRemaining: order.heldCashRemaining },
    fees: rules.fees, lotSize: LOT_SIZE, availableOn,
  });
  recordPostings(state, outcome.postings);
  order.filledQuantity += fillQuantity;
  order.heldCashRemaining -= outcome.cashReleased;
  if (order.filledQuantity === order.quantity) order.closed = true;
}

function applyCancel(state: SimState, step: Extract<StepOp, { kind: "cancel" }>): void {
  const openOrders = state.orders.filter((order) => !order.closed && order.filledQuantity < order.quantity);
  if (openOrders.length === 0) return;
  const order = openOrders[step.orderIdx % openOrders.length]!;
  recordPostings(state, basePolicy.releasePostings({
    accountId: USER_ACCOUNT, symbol: "FPT", side: order.side,
    unfilledQuantity: order.quantity - order.filledQuantity, heldCashRemaining: order.heldCashRemaining,
  }));
  order.heldCashRemaining = 0;
  order.closed = true;
}

function applySettle(state: SimState, step: Extract<StepOp, { kind: "settle" }>): void {
  const lots: PendingLot[] = [];
  for (const [key, quantity] of state.pendingLots.entries()) {
    const [symbol, availableOn] = key.split("|");
    lots.push({ symbol: symbol!, availableOn: availableOn!, quantity });
  }
  const due = dueSettlementLots(lots, addDays(FIRST_TRADE_DATE, step.dayOffset));
  recordPostings(state, basePolicy.settlementPostings({ accountId: USER_ACCOUNT, dueLots: due }));
}

function assertInvariants(state: SimState): void {
  expect(state.journals.every((journal) => isBalanced(journal))).toBe(true);
  for (const [key, amount] of state.projection.entries()) {
    if (key.startsWith(`${USER_ACCOUNT}|`)) expect(amount).toBeGreaterThanOrEqual(0);
  }
  const cashSum =
    getValue(state.projection, `${USER_ACCOUNT}|cash.available|VND`) +
    getValue(state.projection, `${USER_ACCOUNT}|cash.held|VND`) +
    getValue(state.projection, `${SYSTEM_ACCOUNT_ID}|sys.fees|VND`) +
    getValue(state.projection, `${SYSTEM_ACCOUNT_ID}|sys.tax|VND`) +
    getValue(state.projection, `${SYSTEM_ACCOUNT_ID}|sys.market|VND`);
  expect(cashSum).toBe(BASE_INITIAL_CASH);

  const openBuyHeld = state.orders
    .filter((order) => order.side === "buy" && !order.closed)
    .reduce((sum, order) => sum + order.heldCashRemaining, 0);
  expect(getValue(state.projection, `${USER_ACCOUNT}|cash.held|VND`)).toBe(openBuyHeld);

  const secSum =
    getValue(state.projection, `${USER_ACCOUNT}|sec.available|FPT`) +
    getValue(state.projection, `${USER_ACCOUNT}|sec.held|FPT`) +
    getValue(state.projection, `${USER_ACCOUNT}|sec.pending|FPT`) +
    getValue(state.projection, `${SYSTEM_ACCOUNT_ID}|sys.market|FPT`);
  expect(secSum).toBe(0);
}

function runSequence(steps: readonly StepOp[]): void {
  const state: SimState = { projection: new Map(), pendingLots: new Map(), journals: [], orders: [] };
  recordPostings(state, openingPostings({ accountId: USER_ACCOUNT, initialCash: BASE_INITIAL_CASH }));
  recordPostings(state, [
    { accountId: USER_ACCOUNT, bucket: "sec.available", unit: "FPT", amount: INITIAL_SHARES, availableOn: null },
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "FPT", amount: -INITIAL_SHARES, availableOn: null },
  ]);
  for (const step of steps) {
    const price = MIN_PRICE + ("tickIndex" in step ? step.tickIndex : 0) * TICK;
    if (step.kind === "place") applyPlace(state, step, price);
    else if (step.kind === "fill") applyFill(state, step, price);
    else if (step.kind === "cancel") applyCancel(state, step);
    else applySettle(state, step);
    assertInvariants(state);
  }
}

describe("ledger property invariants", () => {
  it("conserves cash and shares across arbitrary place/fill/cancel/settle sequences", () => {
    fc.assert(fc.property(fc.array(stepArb, { minLength: 1, maxLength: 40 }), runSequence), {
      numRuns: PROPERTY_RUNS,
    });
  });
});
