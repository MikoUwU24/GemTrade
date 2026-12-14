import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import {
  FX_SPREAD_BPS,
  INTERNATIONAL_INITIAL_CASH,
  marketRulesSeedSchema,
  type OrderSide,
  type UsFeeRuleParams,
  WALLET_CURRENCIES,
  type WalletCurrency,
} from "@gemtrade/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  applyFx,
  barFillCap,
  BPS_DENOMINATOR,
  buildRuleSet,
  dueSettlementLots,
  fxQuote,
  internationalPolicy,
  isBalanced,
  isOnTick,
  matchInternationalOrder,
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
const rules = buildRuleSet(seed, "2030-01-07");

const USER_ACCOUNT = "11111111-1111-4111-8111-111111111111";
const AAPL: TradableInstrument = { symbol: "AAPL.US", kind: "stock", exchange: "NASDAQ", status: "listed" };
const INITIAL_SHARES = 1_000;
const MIN_PRICE = 10_000;
const MAX_PRICE = 40_000;
const REF_PRICE = 25_000;
const MAX_QUANTITY = 50;
const MAX_STEPS = 40;
const PROPERTY_RUNS = 250;
const FIRST_TRADE_DATE = "2030-01-07";
const MS_PER_DAY = 86_400_000;
const ISO_DATE_LENGTH = 10;
const MAX_ORDER_INDEX = 100;
const MAX_DAY_OFFSET = 4;
const FX_DECIMALS = 4;
const FX_RATE_SCALE = 10_000;
const MIN_FX_RATE_INT = 5_000;
const MAX_FX_RATE_INT = 25_000;
const MIN_JPY_RATE_INT = 800_000;
const MAX_JPY_RATE_INT = 2_000_000;
const MAX_FX_AMOUNT = 100_000_000;
const MAX_BAR_VOLUME = 50_000;
const MAX_BAR_OFFSET_MS = 120_000;
const BASE_TS_MS = Date.parse("2030-01-07T15:00:00.000Z");

interface SimOrder {
  readonly side: OrderSide;
  readonly type: "LO" | "MKT";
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
  | { readonly kind: "place"; readonly side: OrderSide; readonly type: "LO" | "MKT"; readonly quantity: number; readonly price: number }
  | { readonly kind: "fill"; readonly orderIdx: number; readonly quantity: number; readonly priceDelta: number }
  | { readonly kind: "cancel"; readonly orderIdx: number }
  | { readonly kind: "settle"; readonly dayOffset: number };

const stepArb: fc.Arbitrary<StepOp> = fc.oneof(
  fc.record({
    kind: fc.constant("place" as const),
    side: fc.constantFrom<OrderSide>("buy", "sell"),
    type: fc.constantFrom<"LO" | "MKT">("LO", "MKT"),
    quantity: fc.integer({ min: 1, max: MAX_QUANTITY }),
    price: fc.integer({ min: MIN_PRICE, max: MAX_PRICE }),
  }),
  fc.record({
    kind: fc.constant("fill" as const),
    orderIdx: fc.integer({ min: 0, max: MAX_ORDER_INDEX }),
    quantity: fc.integer({ min: 1, max: MAX_QUANTITY }),
    priceDelta: fc.integer({ min: 0, max: 500 }),
  }),
  fc.record({ kind: fc.constant("cancel" as const), orderIdx: fc.integer({ min: 0, max: MAX_ORDER_INDEX }) }),
  fc.record({ kind: fc.constant("settle" as const), dayOffset: fc.integer({ min: 0, max: MAX_DAY_OFFSET }) }),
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

function applyPlace(state: SimState, step: Extract<StepOp, { kind: "place" }>, usFees: UsFeeRuleParams): void {
  const cashAvailable = getValue(state.projection, `${USER_ACCOUNT}|cash.available|USD`);
  const positionAvailable = getValue(state.projection, `${USER_ACCOUNT}|sec.available|AAPL.US`);
  const check = internationalPolicy.checkOrder({
    draft: {
      side: step.side,
      type: step.type,
      quantity: step.quantity,
      limitPrice: step.type === "LO" ? step.price : null,
    },
    instrument: AAPL,
    phase: "CONT",
    limits: { ref: REF_PRICE },
    rules: { ...rules, usFees },
    balances: { cashAvailable, positionAvailable },
  });
  if (!check.ok) return;
  if (step.side === "sell") expect(step.quantity).toBeLessThanOrEqual(positionAvailable);
  recordPostings(
    state,
    internationalPolicy.holdPostings({
      accountId: USER_ACCOUNT,
      symbol: "AAPL.US",
      side: step.side,
      quantity: step.quantity,
      holdCash: check.holdCash,
    }),
  );
  state.orders.push({
    side: step.side,
    type: step.type,
    quantity: step.quantity,
    filledQuantity: 0,
    limitPrice: step.type === "LO" ? step.price : null,
    holdPrice: check.holdPrice,
    heldCashRemaining: check.holdCash,
    closed: false,
  });
}

function applyFill(state: SimState, step: Extract<StepOp, { kind: "fill" }>, usFees: UsFeeRuleParams): void {
  const openOrders = state.orders.filter((order) => !order.closed && order.filledQuantity < order.quantity);
  if (openOrders.length === 0) return;
  const order = openOrders[step.orderIdx % openOrders.length]!;
  const fillQuantity = Math.min(order.quantity - order.filledQuantity, step.quantity);
  const fillPrice =
    order.side === "buy"
      ? Math.max(rules.us.minTradablePrice, order.holdPrice! - step.priceDelta)
      : order.limitPrice ?? REF_PRICE;
  const availableOn = settlementDate({
    tradeDate: FIRST_TRADE_DATE,
    days: rules.us.settlementDays,
    nonTradingDates: new Set(),
  });
  const outcome = internationalPolicy.fillPostings({
    accountId: USER_ACCOUNT,
    symbol: "AAPL.US",
    side: order.side,
    fill: { quantity: fillQuantity, price: fillPrice },
    order: {
      quantity: order.quantity,
      filledQuantity: order.filledQuantity,
      holdPrice: order.holdPrice,
      heldCashRemaining: order.heldCashRemaining,
    },
    fees: usFees,
    lotSize: rules.us.lotSize,
    availableOn,
  });
  if (order.side === "buy") {
    expect(outcome.cashReleased).toBeLessThanOrEqual(order.heldCashRemaining);
    expect(fillQuantity * fillPrice + outcome.fee).toBeLessThanOrEqual(outcome.cashReleased);
  }
  recordPostings(state, outcome.postings);
  order.filledQuantity += fillQuantity;
  order.heldCashRemaining -= outcome.cashReleased;
  if (order.filledQuantity === order.quantity) order.closed = true;
}

function applyCancel(state: SimState, step: Extract<StepOp, { kind: "cancel" }>): void {
  const openOrders = state.orders.filter((order) => !order.closed && order.filledQuantity < order.quantity);
  if (openOrders.length === 0) return;
  const order = openOrders[step.orderIdx % openOrders.length]!;
  recordPostings(
    state,
    internationalPolicy.releasePostings({
      accountId: USER_ACCOUNT,
      symbol: "AAPL.US",
      side: order.side,
      unfilledQuantity: order.quantity - order.filledQuantity,
      heldCashRemaining: order.heldCashRemaining,
    }),
  );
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
  recordPostings(state, internationalPolicy.settlementPostings({ accountId: USER_ACCOUNT, dueLots: due }));
}

function assertInvariants(state: SimState): void {
  expect(state.journals.every((journal) => isBalanced(journal))).toBe(true);
  for (const [key, amount] of state.projection.entries()) {
    if (key.startsWith(`${USER_ACCOUNT}|`)) expect(amount).toBeGreaterThanOrEqual(0);
  }
  const cashSum =
    getValue(state.projection, `${USER_ACCOUNT}|cash.available|USD`) +
    getValue(state.projection, `${USER_ACCOUNT}|cash.held|USD`) +
    getValue(state.projection, `${SYSTEM_ACCOUNT_ID}|sys.fees|USD`) +
    getValue(state.projection, `${SYSTEM_ACCOUNT_ID}|sys.tax|USD`) +
    getValue(state.projection, `${SYSTEM_ACCOUNT_ID}|sys.market|USD`);
  expect(cashSum).toBe(INTERNATIONAL_INITIAL_CASH);

  const openBuyHeld = state.orders
    .filter((order) => order.side === "buy" && !order.closed)
    .reduce((sum, order) => sum + order.heldCashRemaining, 0);
  expect(getValue(state.projection, `${USER_ACCOUNT}|cash.held|USD`)).toBe(openBuyHeld);

  const secSum =
    getValue(state.projection, `${USER_ACCOUNT}|sec.available|AAPL.US`) +
    getValue(state.projection, `${USER_ACCOUNT}|sec.held|AAPL.US`) +
    getValue(state.projection, `${USER_ACCOUNT}|sec.pending|AAPL.US`) +
    getValue(state.projection, `${SYSTEM_ACCOUNT_ID}|sys.market|AAPL.US`);
  expect(secSum).toBe(0);
}

function formatScaledRate(scaled: number): string {
  const whole = Math.floor(scaled / FX_RATE_SCALE);
  const frac = String(scaled % FX_RATE_SCALE).padStart(FX_DECIMALS, "0");
  return `${String(whole)}.${frac}`;
}

describe("international ledger property invariants", () => {
  it("conserves USD and shares and never exceeds buy hold across arbitrary sequences", () => {
    const feesArb: fc.Arbitrary<UsFeeRuleParams> = fc.constantFrom(
      rules.usFees,
      { buyFeeBps: 10, sellFeeBps: 10, secFeeSellPerMillion: 28 },
    );
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: MAX_STEPS }), feesArb, (steps, usFees) => {
        const state: SimState = { projection: new Map(), pendingLots: new Map(), journals: [], orders: [] };
        recordPostings(
          state,
          openingPostings({ accountId: USER_ACCOUNT, initialCash: INTERNATIONAL_INITIAL_CASH, cashUnit: "USD" }),
        );
        recordPostings(state, [
          { accountId: USER_ACCOUNT, bucket: "sec.available", unit: "AAPL.US", amount: INITIAL_SHARES, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "AAPL.US", amount: -INITIAL_SHARES, availableOn: null },
        ]);
        for (const step of steps) {
          if (step.kind === "place") applyPlace(state, step, usFees);
          else if (step.kind === "fill") applyFill(state, step, usFees);
          else if (step.kind === "cancel") applyCancel(state, step);
          else applySettle(state, step);
          assertInvariants(state);
        }
      }),
      { numRuns: PROPERTY_RUNS },
    );
  });
});

const MATCH_PROPERTY_ARB = fc.record({
  side: fc.constantFrom<OrderSide>("buy", "sell"),
  type: fc.constantFrom<"LO" | "MKT">("LO", "MKT"),
  quantity: fc.integer({ min: 1, max: 5_000 }),
  limitPrice: fc.integer({ min: MIN_PRICE, max: MAX_PRICE }),
  placedOffsetMs: fc.integer({ min: 0, max: MAX_BAR_OFFSET_MS }),
  barOffsetMs: fc.integer({ min: 0, max: MAX_BAR_OFFSET_MS }),
  open: fc.integer({ min: MIN_PRICE, max: MAX_PRICE }),
  spread: fc.integer({ min: 0, max: 2_000 }),
  volume: fc.integer({ min: 0, max: MAX_BAR_VOLUME }),
  feed: fc.constantFrom<"iex" | "sip">("iex", "sip"),
});

describe("international matching property invariants", () => {
  it("obeys bar eligibility, volume cap, and directional MKT slippage", () => {
    fc.assert(
      fc.property(MATCH_PROPERTY_ARB, (input) => {
        const bar = {
          start: new Date(BASE_TS_MS + input.barOffsetMs),
          open: input.open,
          high: input.open + input.spread,
          low: Math.max(rules.us.minTradablePrice, input.open - input.spread),
          volume: input.volume,
          feed: input.feed,
        };
        const order = {
          side: input.side,
          type: input.type,
          quantity: input.quantity,
          filledQuantity: 0,
          limitPrice: input.type === "LO" ? input.limitPrice : null,
          placedAt: new Date(BASE_TS_MS + input.placedOffsetMs),
        };
        const fill = matchInternationalOrder(order, bar, rules.us);
        if (input.barOffsetMs < input.placedOffsetMs || input.volume === 0) {
          expect(fill).toBeNull();
          return;
        }
        if (fill === null) return;
        expect(fill.quantity).toBeGreaterThanOrEqual(1);
        expect(fill.quantity).toBeLessThanOrEqual(Math.min(input.quantity, barFillCap(bar, rules.us)));
        expect(isOnTick(fill.price, rules.us.tickSizes)).toBe(true);
        if (input.type === "MKT") {
          if (input.side === "buy") expect(fill.price).toBeGreaterThanOrEqual(bar.open);
          else expect(fill.price).toBeLessThanOrEqual(bar.open);
        }
      }),
      { numRuns: PROPERTY_RUNS },
    );
  });
});

const FX_RATES_ARB = fc.record({
  EURUSD: fc.integer({ min: MIN_FX_RATE_INT, max: MAX_FX_RATE_INT }).map(formatScaledRate),
  GBPUSD: fc.integer({ min: MIN_FX_RATE_INT, max: MAX_FX_RATE_INT }).map(formatScaledRate),
  USDJPY: fc.integer({ min: MIN_JPY_RATE_INT, max: MAX_JPY_RATE_INT }).map(formatScaledRate),
});

function assertRoundTripLoss(input: {
  readonly amount: number;
  readonly from: WalletCurrency;
  readonly to: WalletCurrency;
  readonly rates: { readonly EURUSD: string; readonly GBPUSD: string; readonly USDJPY: string };
}): void {
  const keep = BigInt(BPS_DENOMINATOR - FX_SPREAD_BPS);
  const denom = BigInt(BPS_DENOMINATOR);
  const mid = applyFx({
    amountFromMinor: input.amount,
    from: input.from,
    to: input.to,
    rate: fxQuote(input.from, input.to, input.rates),
    spreadBps: FX_SPREAD_BPS,
  });
  const back = applyFx({
    amountFromMinor: mid,
    from: input.to,
    to: input.from,
    rate: fxQuote(input.to, input.from, input.rates),
    spreadBps: FX_SPREAD_BPS,
  });
  const maxAfterTwoSpreads = Number((BigInt(input.amount) * keep * keep) / (denom * denom));
  expect(back).toBeLessThanOrEqual(maxAfterTwoSpreads);
  expect(back).toBeLessThanOrEqual(input.amount);
}

describe("FX round-trip property invariants (BR-189)", () => {
  it("USD → EUR → USD loses at least the two spreads and never creates money", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: MAX_FX_AMOUNT }), FX_RATES_ARB, (amount, rates) => {
        assertRoundTripLoss({ amount, from: "USD", to: "EUR", rates });
      }),
      { numRuns: PROPERTY_RUNS },
    );
  });

  it("any wallet currency round trip never creates money", () => {
    const roundTripArb = fc.record({
      amount: fc.integer({ min: 0, max: MAX_FX_AMOUNT }),
      from: fc.constantFrom<WalletCurrency>(...WALLET_CURRENCIES),
      to: fc.constantFrom<WalletCurrency>(...WALLET_CURRENCIES),
      rates: FX_RATES_ARB,
    });
    fc.assert(fc.property(roundTripArb, assertRoundTripLoss), { numRuns: PROPERTY_RUNS });
  });
});
