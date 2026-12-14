import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema, type OrderSide, type OrderType, type SessionPhase } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  basePolicy,
  buildRuleSet,
  FillAboveHoldPriceError,
  isBalanced,
  nextAverageCost,
  type OrderCheckInput,
  SYSTEM_ACCOUNT_ID,
  type TradableInstrument,
} from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const SEED_PATH = resolve(CONTRACTS_DIR, "market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
const rules = buildRuleSet(seed, "2027-01-18");

const USER_ACCOUNT = "11111111-1111-1111-1111-111111111111";
const FPT: TradableInstrument = { symbol: "FPT", kind: "stock", exchange: "HOSE", status: "listed" };
const LIMITS = { ref: 44_900, ceil: 48_000, floor: 41_800 };
const DEFAULT_CASH = 100_000_000;
const DEFAULT_SHARES = 100;
const DEFAULT_LIMIT_PRICE = 44_500;
const SETTLEMENT_DATE = "2026-11-25";

const DEFAULT_INPUT: OrderCheckInput = {
  draft: { side: "buy", type: "LO", quantity: DEFAULT_SHARES, limitPrice: DEFAULT_LIMIT_PRICE },
  instrument: FPT,
  phase: "CONT",
  limits: LIMITS,
  rules,
  balances: { cashAvailable: DEFAULT_CASH, positionAvailable: DEFAULT_SHARES },
};

function makeInput(overrides?: {
  side?: OrderSide;
  type?: OrderType;
  quantity?: number;
  limitPrice?: number | null;
  phase?: SessionPhase;
  cashAvailable?: number;
  positionAvailable?: number;
  instrument?: TradableInstrument;
}): OrderCheckInput {
  if (overrides === undefined) return DEFAULT_INPUT;
  return {
    draft: {
      side: overrides.side ?? DEFAULT_INPUT.draft.side,
      type: overrides.type ?? DEFAULT_INPUT.draft.type,
      quantity: overrides.quantity ?? DEFAULT_INPUT.draft.quantity,
      limitPrice: overrides.limitPrice === undefined ? DEFAULT_LIMIT_PRICE : overrides.limitPrice,
    },
    instrument: overrides.instrument ?? FPT,
    phase: overrides.phase ?? "CONT",
    limits: LIMITS,
    rules,
    balances: {
      cashAvailable: overrides.cashAvailable ?? DEFAULT_CASH,
      positionAvailable: overrides.positionAvailable ?? DEFAULT_SHARES,
    },
  };
}

describe("basePolicy.checkOrder", () => {
  it.each([
    ["odd lot", { quantity: 150 }, "ORDER_QUANTITY_LOT_INVALID"],
    ["off tick", { limitPrice: 44_520 }, "ORDER_PRICE_TICK_INVALID"],
    ["above ceil", { limitPrice: 48_050 }, "ORDER_PRICE_OUT_OF_BAND"],
    ["MKT in ATO", { type: "MKT" as const, limitPrice: null, phase: "ATO" as const }, "ORDER_TYPE_PHASE_MISMATCH"],
    ["cash short", { cashAvailable: 4_456_674 }, "ORDER_CASH_INSUFFICIENT"],
    ["oversell", { side: "sell" as const, quantity: 200, limitPrice: 45_000 }, "ORDER_POSITION_INSUFFICIENT"],
  ])("%s → %s", (_label, overrides, expectedCode) => {
    const result = basePolicy.checkOrder(makeInput(overrides));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(expectedCode);
    }
  });

  it("accepts a buy LO with hold = qty × limit + per-lot fee", () => {
    const exactCash = 4_456_675;
    expect(basePolicy.checkOrder(makeInput({ cashAvailable: exactCash, positionAvailable: 0 }))).toEqual({
      ok: true,
      holdPrice: DEFAULT_LIMIT_PRICE,
      holdCash: exactCash,
    });
  });

  it("holds a MKT buy at the ceiling", () => {
    const result = basePolicy.checkOrder(makeInput({ type: "MKT", limitPrice: null }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.holdPrice).toBe(LIMITS.ceil);
    }
  });

  it("rejects a future on a base account", () => {
    const future: TradableInstrument = { symbol: "VN30F2612", kind: "future", exchange: "HNX", status: "listed" };
    const result = basePolicy.checkOrder(makeInput({ instrument: future }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("ORDER_INSTRUMENT_NOT_TRADABLE");
    }
  });
});

describe("basePolicy cross-market exchange guard", () => {
  it.each(["NASDAQ", "NYSE", "INDEX"] as const)("rejects listed %s stock with ORDER_INSTRUMENT_NOT_TRADABLE", (exchange) => {
    const nonVn: TradableInstrument = { symbol: "AAPL.US", kind: "stock", exchange, status: "listed" };
    expect(basePolicy.checkOrder(makeInput({ instrument: nonVn }))).toMatchObject({
      ok: false,
      code: "ORDER_INSTRUMENT_NOT_TRADABLE",
    });
  });

  it.each(["HOSE", "HNX", "UPCOM"] as const)("accepts listed %s stock on a base account", (exchange) => {
    const vnStock: TradableInstrument = { symbol: "TEST", kind: "stock", exchange, status: "listed" };
    expect(basePolicy.checkOrder(makeInput({ instrument: vnStock })).ok).toBe(true);
  });
});

describe("basePolicy fill buy postings", () => {
  it("fill buy 100 @ 65,000 matches technical-design §4.4", () => {
    const expectedFee = 9_750;
    const expectedHold = 6_509_750;
    const expectedPrincipal = 6_500_000;
    const expectedPostingCount = 5;
    const outcome = basePolicy.fillPostings({
      accountId: USER_ACCOUNT,
      symbol: "FPT",
      side: "buy",
      fill: { quantity: DEFAULT_SHARES, price: 65_000 },
      order: { quantity: DEFAULT_SHARES, filledQuantity: 0, holdPrice: 65_000, heldCashRemaining: expectedHold },
      fees: rules.fees,
      lotSize: DEFAULT_SHARES,
      availableOn: SETTLEMENT_DATE,
    });
    expect(outcome.fee).toBe(expectedFee);
    expect(outcome.cashReleased).toBe(expectedHold);
    expect(outcome.postings).toEqual(
      expect.arrayContaining([
        { accountId: USER_ACCOUNT, bucket: "cash.held", unit: "VND", amount: -expectedHold, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "VND", amount: expectedPrincipal, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.fees", unit: "VND", amount: expectedFee, availableOn: null },
        { accountId: USER_ACCOUNT, bucket: "sec.pending", unit: "FPT", amount: DEFAULT_SHARES, availableOn: SETTLEMENT_DATE },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "FPT", amount: -DEFAULT_SHARES, availableOn: null },
      ]),
    );
    expect(outcome.postings).toHaveLength(expectedPostingCount);
    expect(isBalanced(outcome.postings)).toBe(true);
  });
});

describe("basePolicy fill sell postings", () => {

  it("fill sell credits cost − fee − tax", () => {
    const expectedFee = 6_900;
    const expectedTax = 4_600;
    const expectedCredit = 4_588_500;
    const outcome = basePolicy.fillPostings({
      accountId: USER_ACCOUNT,
      symbol: "FPT",
      side: "sell",
      fill: { quantity: DEFAULT_SHARES, price: 46_000 },
      order: { quantity: DEFAULT_SHARES, filledQuantity: 0, holdPrice: null, heldCashRemaining: 0 },
      fees: rules.fees,
      lotSize: DEFAULT_SHARES,
      availableOn: SETTLEMENT_DATE,
    });
    expect(outcome.fee).toBe(expectedFee);
    expect(outcome.tax).toBe(expectedTax);
    expect(outcome.cashReleased).toBe(0);
    expect(outcome.postings).toEqual(
      expect.arrayContaining([
        { accountId: USER_ACCOUNT, bucket: "cash.available", unit: "VND", amount: expectedCredit, availableOn: null },
      ]),
    );
    expect(isBalanced(outcome.postings)).toBe(true);
  });
});

describe("basePolicy settlement & average cost", () => {
  it("settlementPostings moves each due lot pending → available and balances", () => {
    const postings = basePolicy.settlementPostings({
      accountId: USER_ACCOUNT,
      dueLots: [{ symbol: "FPT", availableOn: SETTLEMENT_DATE, quantity: DEFAULT_SHARES }],
    });
    expect(postings).toEqual([
      { accountId: USER_ACCOUNT, bucket: "sec.pending", unit: "FPT", amount: -DEFAULT_SHARES, availableOn: SETTLEMENT_DATE },
      { accountId: USER_ACCOUNT, bucket: "sec.available", unit: "FPT", amount: DEFAULT_SHARES, availableOn: null },
    ]);
    expect(isBalanced(postings)).toBe(true);
    expect(basePolicy.settlementPostings({ accountId: USER_ACCOUNT, dueLots: [] })).toEqual([]);
  });

  it("nextAverageCost includes fees, half-up", () => {
    const expectedAverage = 44_817;
    expect(
      nextAverageCost({
        previousQuantity: DEFAULT_SHARES,
        previousAverage: 44_567,
        quantity: DEFAULT_SHARES,
        cost: 4_500_000,
        fee: 6_750,
      }),
    ).toBe(expectedAverage);
  });
});

describe("basePolicy fill buy above the hold price (review I3)", () => {
  it("throws FillAboveHoldPriceError instead of debiting more than the hold", () => {
    const holdPrice = 48_000;
    const fillPrice = 48_100;
    const heldCash = 4_807_200;
    expect(() =>
      basePolicy.fillPostings({
        accountId: USER_ACCOUNT,
        symbol: "FPT",
        side: "buy",
        fill: { quantity: DEFAULT_SHARES, price: fillPrice },
        order: { quantity: DEFAULT_SHARES, filledQuantity: 0, holdPrice, heldCashRemaining: heldCash },
        fees: rules.fees,
        lotSize: DEFAULT_SHARES,
        availableOn: SETTLEMENT_DATE,
      }),
    ).toThrow(FillAboveHoldPriceError);
  });
});
