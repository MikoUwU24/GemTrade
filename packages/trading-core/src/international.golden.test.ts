import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import {
  marketRulesSeedSchema,
  type OrderSide,
  type OrderType,
  type SessionPhase,
  type UsFeeRuleParams,
  type UsRuleParams,
} from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  barFillCap,
  buildRuleSet,
  estimateUsBuyHold,
  FillAboveHoldPriceError,
  instrumentRules,
  internationalPolicy,
  internationalPolicyFor,
  isBalanced,
  isEligibleBar,
  marketFillPrice,
  type MatchBar,
  matchInternationalOrder,
  type PendingUsOrder,
  SYSTEM_ACCOUNT_ID,
  type TradableInstrument,
  usBuyFee,
  usSecFee,
  usSellFee,
} from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const SEED_PATH = resolve(CONTRACTS_DIR, "market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
const rules = buildRuleSet(seed, "2030-01-07");

const USER_ACCOUNT = "11111111-1111-4111-8111-111111111111";
const AAPL: TradableInstrument = { symbol: "AAPL.US", kind: "stock", exchange: "NASDAQ", status: "listed" };
const SPY: TradableInstrument = { symbol: "SPY.US", kind: "etf", exchange: "NYSE", status: "listed" };
const SETTLEMENT_DATE = "2030-01-08";
const REF_PRICE = 33_865;
const DEFAULT_QUANTITY = 10;
const DEFAULT_CASH_CENTS = 10_000_000;
const DEFAULT_SHARES = 100;
const ORDER_10_07_ET = new Date("2030-01-07T15:07:00.000Z");
const BAR_10_00_ET = new Date("2030-01-07T15:00:00.000Z");
const BAR_10_15_ET = new Date("2030-01-07T15:15:00.000Z");
const ONE_MS_BEFORE_ORDER = new Date(ORDER_10_07_ET.getTime() - 1);

const FIVE_CENT_TICK_RULES: UsRuleParams = {
  ...rules.us,
  tickSizes: [{ minPrice: 100, tick: 5 }],
};

const LOT_100_RULES: UsRuleParams = {
  ...rules.us,
  lotSize: 100,
};

function makeBar(overrides?: Partial<MatchBar>): MatchBar {
  return {
    start: BAR_10_15_ET,
    open: REF_PRICE,
    high: 34_000,
    low: 33_700,
    volume: 100,
    feed: "iex",
    ...overrides,
  };
}

function makeOrder(overrides?: Partial<PendingUsOrder>): PendingUsOrder {
  return {
    side: "buy",
    type: "LO",
    quantity: DEFAULT_QUANTITY,
    filledQuantity: 0,
    limitPrice: 33_800,
    placedAt: ORDER_10_07_ET,
    ...overrides,
  };
}

interface GoldenMatchCase {
  readonly name: string;
  readonly order: PendingUsOrder;
  readonly bar: MatchBar;
  readonly usRules?: UsRuleParams;
  readonly expected: { readonly quantity: number; readonly price: number } | null;
}

const MATCH_CASES: readonly GoldenMatchCase[] = [
  {
    name: "LO buy fills at limit when bar low < limit",
    order: makeOrder({ side: "buy", type: "LO", quantity: 10, limitPrice: 33_800 }),
    bar: makeBar({ low: 33_750 }),
    expected: { quantity: 10, price: 33_800 },
  },
  {
    name: "LO buy fills at limit when bar low === limit",
    order: makeOrder({ side: "buy", type: "LO", quantity: 10, limitPrice: 33_700 }),
    bar: makeBar({ low: 33_700 }),
    expected: { quantity: 10, price: 33_700 },
  },
  {
    name: "LO buy does not fill when bar low > limit",
    order: makeOrder({ side: "buy", type: "LO", quantity: 10, limitPrice: 33_699 }),
    bar: makeBar({ low: 33_700 }),
    expected: null,
  },
  {
    name: "LO sell fills at limit when bar high > limit",
    order: makeOrder({ side: "sell", type: "LO", quantity: 10, limitPrice: 33_900 }),
    bar: makeBar({ high: 34_000 }),
    expected: { quantity: 10, price: 33_900 },
  },
  {
    name: "LO sell fills at limit when bar high === limit",
    order: makeOrder({ side: "sell", type: "LO", quantity: 10, limitPrice: 34_000 }),
    bar: makeBar({ high: 34_000 }),
    expected: { quantity: 10, price: 34_000 },
  },
  {
    name: "LO sell does not fill when bar high < limit",
    order: makeOrder({ side: "sell", type: "LO", quantity: 10, limitPrice: 34_001 }),
    bar: makeBar({ high: 34_000 }),
    expected: null,
  },
  {
    name: "RF8: §18.5 example — order at 10:07 ET ignores 10:00–10:15 ET bar even though it ends after 10:07",
    order: makeOrder({ placedAt: ORDER_10_07_ET }),
    bar: makeBar({ start: BAR_10_00_ET }),
    expected: null,
  },
  {
    name: "RF8: §18.5 example — order at 10:07 ET fills on 10:15–10:30 ET bar",
    order: makeOrder({ placedAt: ORDER_10_07_ET }),
    bar: makeBar({ start: BAR_10_15_ET }),
    expected: { quantity: 10, price: 33_800 },
  },
  {
    name: "RF8: bar starting 1 ms before placedAt does not fill",
    order: makeOrder({ placedAt: ORDER_10_07_ET }),
    bar: makeBar({ start: ONE_MS_BEFORE_ORDER }),
    expected: null,
  },
  {
    name: "RF8: bar starting at exact placedAt is eligible and fills",
    order: makeOrder({ placedAt: ORDER_10_07_ET }),
    bar: makeBar({ start: ORDER_10_07_ET }),
    expected: { quantity: 10, price: 33_800 },
  },
  {
    name: "RF9: MKT buy open=33865 fills at ceil_tick(33865 × 1.001) = 33899",
    order: makeOrder({ side: "buy", type: "MKT", limitPrice: null, quantity: 5 }),
    bar: makeBar({ open: REF_PRICE }),
    expected: { quantity: 5, price: 33_899 },
  },
  {
    name: "RF9: MKT sell open=33865 fills at floor_tick(33865 × 0.999) = 33831",
    order: makeOrder({ side: "sell", type: "MKT", limitPrice: null, quantity: 5 }),
    bar: makeBar({ open: REF_PRICE }),
    expected: { quantity: 5, price: 33_831 },
  },
  {
    name: "RF9: MKT buy rounds up to 5-cent tick when configured",
    order: makeOrder({ side: "buy", type: "MKT", limitPrice: null, quantity: 5 }),
    bar: makeBar({ open: REF_PRICE }),
    usRules: FIVE_CENT_TICK_RULES,
    expected: { quantity: 5, price: 33_900 },
  },
  {
    name: "RF9: MKT sell rounds down to 5-cent tick when configured",
    order: makeOrder({ side: "sell", type: "MKT", limitPrice: null, quantity: 5 }),
    bar: makeBar({ open: REF_PRICE }),
    usRules: FIVE_CENT_TICK_RULES,
    expected: { quantity: 5, price: 33_830 },
  },
  {
    name: "RF10: IEX bar volume 100 (factor 31) caps fill at 310 (partial fill of 500)",
    order: makeOrder({ quantity: 500 }),
    bar: makeBar({ volume: 100, feed: "iex" }),
    expected: { quantity: 310, price: 33_800 },
  },
  {
    name: "RF10: SIP bar volume 100 (factor 1) caps fill at 10 (partial fill of 25)",
    order: makeOrder({ quantity: 25 }),
    bar: makeBar({ volume: 100, feed: "sip" }),
    expected: { quantity: 10, price: 33_800 },
  },
  {
    name: "RF10: zero-volume IEX bar never fills",
    order: makeOrder({ quantity: 1 }),
    bar: makeBar({ volume: 0, feed: "iex" }),
    expected: null,
  },
  {
    name: "RF10: zero-volume SIP bar never fills",
    order: makeOrder({ quantity: 1 }),
    bar: makeBar({ volume: 0, feed: "sip" }),
    expected: null,
  },
  {
    name: "RF10: SIP volume below 10 (cap rounds down to 0) never fills",
    order: makeOrder({ quantity: 1 }),
    bar: makeBar({ volume: 9, feed: "sip" }),
    expected: null,
  },
  {
    name: "remaining quantity respects filledQuantity",
    order: makeOrder({ quantity: 500, filledQuantity: 310 }),
    bar: makeBar({ volume: 100, feed: "iex" }),
    expected: { quantity: 190, price: 33_800 },
  },
  {
    name: "already filled order returns null",
    order: makeOrder({ quantity: 10, filledQuantity: 10 }),
    bar: makeBar({ volume: 100, feed: "iex" }),
    expected: null,
  },
  {
    name: "LO order with null limitPrice returns null",
    order: makeOrder({ type: "LO", limitPrice: null }),
    bar: makeBar(),
    expected: null,
  },
  {
    name: "lot size > 1 truncates cap to whole lots",
    order: makeOrder({ quantity: 500 }),
    bar: makeBar({ volume: 100, feed: "iex" }),
    usRules: LOT_100_RULES,
    expected: { quantity: 300, price: 33_800 },
  },
];

interface CheckOverrides {
  readonly side?: OrderSide;
  readonly type?: OrderType;
  readonly quantity?: number;
  readonly limitPrice?: number | null;
  readonly phase?: SessionPhase;
  readonly ref?: number;
  readonly cashAvailable?: number;
  readonly positionAvailable?: number;
  readonly instrument?: TradableInstrument;
  readonly usRules?: UsRuleParams;
}

const DEFAULT_CHECK_OPTIONS: Required<CheckOverrides> = {
  side: "buy",
  type: "LO",
  quantity: DEFAULT_QUANTITY,
  limitPrice: REF_PRICE,
  phase: "CONT",
  ref: REF_PRICE,
  cashAvailable: DEFAULT_CASH_CENTS,
  positionAvailable: DEFAULT_SHARES,
  instrument: AAPL,
  usRules: rules.us,
};

function makeCheckInput(overrides: CheckOverrides = {}) {
  const merged = { ...DEFAULT_CHECK_OPTIONS, ...overrides };
  return {
    draft: {
      side: merged.side,
      type: merged.type,
      quantity: merged.quantity,
      limitPrice: merged.limitPrice,
    },
    instrument: merged.instrument,
    phase: merged.phase,
    limits: { ref: merged.ref },
    rules: { ...rules, us: merged.usRules },
    balances: {
      cashAvailable: merged.cashAvailable,
      positionAvailable: merged.positionAvailable,
    },
  };
}

const CHECK_REJECTION_CASES: readonly (readonly [string, CheckOverrides, string])[] = [
  ["session CLOSED", { phase: "CLOSED" }, "ORDER_SESSION_CLOSED"],
  ["session BREAK", { phase: "BREAK" }, "ORDER_SESSION_CLOSED"],
  ["session ATO", { phase: "ATO" }, "ORDER_SESSION_CLOSED"],
  ["session ATC", { phase: "ATC" }, "ORDER_SESSION_CLOSED"],
  ["ATO in CONT", { type: "ATO", limitPrice: null }, "ORDER_TYPE_PHASE_MISMATCH"],
  ["ATC in CONT", { type: "ATC", limitPrice: null }, "ORDER_TYPE_PHASE_MISMATCH"],
  ["suspended stock", { instrument: { ...AAPL, status: "suspended" } }, "ORDER_INSTRUMENT_NOT_TRADABLE"],
  ["CW instrument", { instrument: { symbol: "CW1", kind: "cw", exchange: "NASDAQ", status: "listed" } }, "ORDER_INSTRUMENT_NOT_TRADABLE"],
  ["VN exchange stock", { instrument: { symbol: "FPT", kind: "stock", exchange: "HOSE", status: "listed" } }, "ORDER_INSTRUMENT_NOT_TRADABLE"],
  ["zero quantity", { quantity: 0 }, "ORDER_QUANTITY_LOT_INVALID"],
  ["negative quantity", { quantity: -1 }, "ORDER_QUANTITY_LOT_INVALID"],
  ["odd lot under custom lotSize", { quantity: 50, usRules: LOT_100_RULES }, "ORDER_QUANTITY_LOT_INVALID"],
  ["LO null limitPrice", { limitPrice: null }, "ORDER_PRICE_TICK_INVALID"],
  ["LO below minTradablePrice", { limitPrice: 99 }, "ORDER_PRICE_OUT_OF_BAND"],
  ["LO off tick under custom tick", { limitPrice: 102, usRules: FIVE_CENT_TICK_RULES }, "ORDER_PRICE_TICK_INVALID"],
  ["MKT ref below minTradablePrice", { type: "MKT", limitPrice: null, ref: 99 }, "ORDER_PRICE_OUT_OF_BAND"],
  ["buy cash short by 1 cent", { quantity: 10, limitPrice: 33_865, cashAvailable: 338_649 }, "ORDER_CASH_INSUFFICIENT"],
  ["sell exceeds available", { side: "sell", quantity: 101, positionAvailable: 100 }, "ORDER_POSITION_INSUFFICIENT"],
  // C-F3: US LO has no price band, so a hold past 2^53 cents must reject, never throw (API 500).
  ["LO buy hold past a safe integer", { quantity: 1_000_000, limitPrice: 9_000_000_000_000 }, "ORDER_CASH_INSUFFICIENT"],
  ["MKT buy hold past a safe integer", { type: "MKT", limitPrice: null, quantity: 1_000_000, ref: 9_000_000_000_000 }, "ORDER_CASH_INSUFFICIENT"],
];

describe("RuleSet US and US_FEES scopes", () => {
  it("loads US and US_FEES params from market-rules seed", () => {
    const expectedMinPrice = 100;
    const expectedMktHoldBps = 500;
    const expectedMktSlippageBps = 10;
    const expectedMaxBarVolumeBps = 1_000;
    const expectedIexFactor = 31;
    expect(rules.us.lotSize).toBe(1);
    expect(rules.us.minTradablePrice).toBe(expectedMinPrice);
    expect(rules.us.settlementDays).toBe(1);
    expect(rules.us.mktHoldBps).toBe(expectedMktHoldBps);
    expect(rules.us.mktSlippageBps).toBe(expectedMktSlippageBps);
    expect(rules.us.maxBarVolumeBps).toBe(expectedMaxBarVolumeBps);
    expect(rules.us.iexVolumeFactor).toBe(expectedIexFactor);
    expect(rules.usFees).toEqual({ buyFeeBps: 0, sellFeeBps: 0, secFeeSellPerMillion: 0 });
  });

  it("throws RuleSetIncompleteError when US or US_FEES scope is missing and rejects US instruments in base instrumentRules", () => {
    expect(() => buildRuleSet(seed.filter((record) => record.scope !== "US"), "2030-01-07")).toThrow(/US/);
    expect(() => buildRuleSet(seed.filter((record) => record.scope !== "US_FEES"), "2030-01-07")).toThrow(/US_FEES/);
    expect(() => instrumentRules(AAPL, rules)).toThrow(/not tradable on a base account/);
    expect(() => instrumentRules(SPY, rules)).toThrow(/not tradable on a base account/);
  });
});

describe("international matching golden cases (RF8–RF10)", () => {
  it.each(MATCH_CASES)("$name", ({ order, bar, usRules, expected }) => {
    expect(matchInternationalOrder(order, bar, usRules ?? rules.us)).toEqual(expected);
  });

  it("exposes isEligibleBar, barFillCap, and marketFillPrice directly", () => {
    const iexCap = 310;
    const sipCap = 10;
    const exactOpen = 10_000;
    const exactBuyFill = 10_010;
    const exactSellFill = 9_990;
    expect(isEligibleBar(ORDER_10_07_ET, { start: ONE_MS_BEFORE_ORDER })).toBe(false);
    expect(isEligibleBar(ORDER_10_07_ET, { start: ORDER_10_07_ET })).toBe(true);
    expect(barFillCap({ volume: 100, feed: "iex" }, rules.us)).toBe(iexCap);
    expect(barFillCap({ volume: 100, feed: "sip" }, rules.us)).toBe(sipCap);
    expect(barFillCap({ volume: 0, feed: "iex" }, rules.us)).toBe(0);
    expect(barFillCap({ volume: -5, feed: "sip" }, rules.us)).toBe(0);
    expect(marketFillPrice("buy", exactOpen, rules.us)).toBe(exactBuyFill);
    expect(marketFillPrice("sell", exactOpen, rules.us)).toBe(exactSellFill);
    expect(marketFillPrice("buy", exactOpen, FIVE_CENT_TICK_RULES)).toBe(exactBuyFill);
    expect(marketFillPrice("sell", exactOpen, FIVE_CENT_TICK_RULES)).toBe(exactSellFill);
    expect(() => marketFillPrice("buy", 0, rules.us)).toThrow(RangeError);
  });
});

describe("internationalPolicy metadata and rejections (BR-178, BR-180, BR-181)", () => {
  it("reports international kind, USD default unit, per-currency factory, and allowed kinds", () => {
    expect(internationalPolicy.kind).toBe("international");
    expect(internationalPolicy.cashUnit).toBe("USD");
    expect(internationalPolicyFor("EUR").cashUnit).toBe("EUR");
    expect(internationalPolicyFor("GBP").cashUnit).toBe("GBP");
    expect(internationalPolicyFor("JPY").cashUnit).toBe("JPY");
    expect(internationalPolicy.allowsInstrument("stock")).toBe(true);
    expect(internationalPolicy.allowsInstrument("etf")).toBe(true);
    expect(internationalPolicy.allowsInstrument("cw")).toBe(false);
    expect(internationalPolicy.allowsInstrument("future")).toBe(false);
    expect(internationalPolicy.allowsInstrument("index")).toBe(false);
  });

  it.each(CHECK_REJECTION_CASES)("rejects %s → %s", (_label, overrides, expectedCode) => {
    const result = internationalPolicy.checkOrder(makeCheckInput(overrides));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(expectedCode);
    }
  });
});

describe("internationalPolicy accepted orders", () => {
  it("accepts LO buy at exact minTradablePrice and exact cash balance", () => {
    const minPrice = 100;
    expect(
      internationalPolicy.checkOrder(
        makeCheckInput({ instrument: SPY, quantity: 1, limitPrice: minPrice, cashAvailable: minPrice }),
      ),
    ).toEqual({ ok: true, holdPrice: minPrice, holdCash: minPrice });
  });

  it("holds MKT buy at ceil(ref × (1 + mktHoldBps))", () => {
    const expectedHoldPrice = 35_559;
    const quantity = 2;
    const expectedHoldCash = expectedHoldPrice * quantity;
    expect(
      internationalPolicy.checkOrder(
        makeCheckInput({ type: "MKT", limitPrice: null, quantity, cashAvailable: expectedHoldCash }),
      ),
    ).toEqual({ ok: true, holdPrice: expectedHoldPrice, holdCash: expectedHoldCash });
  });

  it("accepts sell at exact available position with zero cash hold", () => {
    expect(
      internationalPolicy.checkOrder(
        makeCheckInput({ side: "sell", type: "MKT", limitPrice: null, quantity: DEFAULT_SHARES }),
      ),
    ).toEqual({ ok: true, holdPrice: null, holdCash: 0 });
  });
});

describe("internationalPolicy US fees", () => {
  it("computes integer US fees and SEC sell fee (ceil(notional × perMillion / 1e6))", () => {
    const customFees: UsFeeRuleParams = { buyFeeBps: 10, sellFeeBps: 15, secFeeSellPerMillion: 28 };
    const notional = 100_000;
    const expectedBuyFee = 100;
    const expectedSellFee = 150;
    const expectedSecFee = 3;
    const oneMillion = 1_000_000;
    const onePerMillion: UsFeeRuleParams = { buyFeeBps: 0, sellFeeBps: 0, secFeeSellPerMillion: 1 };
    const twoCents = 2;
    const expectedZeroFeeHold = 10_000;
    const expectedWithFeeHold = 10_010;
    expect(usBuyFee(notional, rules.usFees)).toBe(0);
    expect(usSellFee(notional, rules.usFees)).toBe(0);
    expect(usSecFee(notional, rules.usFees)).toBe(0);
    expect(usBuyFee(notional, customFees)).toBe(expectedBuyFee);
    expect(usSellFee(notional, customFees)).toBe(expectedSellFee);
    expect(usSecFee(notional, customFees)).toBe(expectedSecFee);
    expect(usSecFee(oneMillion, onePerMillion)).toBe(1);
    expect(usSecFee(oneMillion + 1, onePerMillion)).toBe(twoCents);
    expect(estimateUsBuyHold({ quantity: 10, price: 1_000, lotSize: 1, fees: rules.usFees })).toBe(expectedZeroFeeHold);
    expect(estimateUsBuyHold({ quantity: 10, price: 1_000, lotSize: 1, fees: customFees })).toBe(expectedWithFeeHold);
    expect(() => usSecFee(-1, onePerMillion)).toThrow(RangeError);
    expect(() => usSecFee(notional, { ...onePerMillion, secFeeSellPerMillion: -1 })).toThrow(RangeError);
  });
});

describe("internationalPolicy buy postings", () => {
  it("emits balanced USD buy hold, partial fill, release, and settlement postings", () => {
    const holdPrice = 35_559;
    const fillPrice = 33_899;
    const quantity = 2;
    const holdCash = holdPrice * quantity;
    const hold = internationalPolicy.holdPostings({
      accountId: USER_ACCOUNT, symbol: "AAPL.US", side: "buy", quantity, holdCash,
    });
    expect(hold.map((entry) => entry.unit)).toEqual(["USD", "USD"]);
    expect(isBalanced(hold)).toBe(true);

    const partial = internationalPolicy.fillPostings({
      accountId: USER_ACCOUNT, symbol: "AAPL.US", side: "buy",
      fill: { quantity: 1, price: fillPrice },
      order: { quantity, filledQuantity: 0, holdPrice, heldCashRemaining: holdCash },
      fees: rules.usFees, lotSize: 1, availableOn: SETTLEMENT_DATE,
    });
    expect(partial.fee).toBe(0);
    expect(partial.tax).toBe(0);
    expect(partial.cashReleased).toBe(holdPrice);
    expect(isBalanced(partial.postings)).toBe(true);

    const release = internationalPolicy.releasePostings({
      accountId: USER_ACCOUNT, symbol: "AAPL.US", side: "buy",
      unfilledQuantity: 1, heldCashRemaining: holdCash - partial.cashReleased,
    });
    expect(release.map((entry) => entry.unit)).toEqual(["USD", "USD"]);
    expect(isBalanced(release)).toBe(true);

    const settle = internationalPolicy.settlementPostings({
      accountId: USER_ACCOUNT, dueLots: [{ symbol: "AAPL.US", availableOn: SETTLEMENT_DATE, quantity: 1 }],
    });
    expect(isBalanced(settle)).toBe(true);
  });
});

describe("internationalPolicy fill guards", () => {
  it("throws FillAboveHoldPriceError when buy fill exceeds holdPrice or holdPrice is null", () => {
    expect(() =>
      internationalPolicy.fillPostings({
        accountId: USER_ACCOUNT, symbol: "AAPL.US", side: "buy",
        fill: { quantity: 1, price: 35_560 },
        order: { quantity: 1, filledQuantity: 0, holdPrice: 35_559, heldCashRemaining: 35_559 },
        fees: rules.usFees, lotSize: 1, availableOn: SETTLEMENT_DATE,
      }),
    ).toThrow(FillAboveHoldPriceError);
    expect(() =>
      internationalPolicy.fillPostings({
        accountId: USER_ACCOUNT, symbol: "AAPL.US", side: "buy",
        fill: { quantity: 1, price: 35_559 },
        order: { quantity: 1, filledQuantity: 0, holdPrice: null, heldCashRemaining: 35_559 },
        fees: rules.usFees, lotSize: 1, availableOn: SETTLEMENT_DATE,
      }),
    ).toThrow(FillAboveHoldPriceError);
  });
});

describe("internationalPolicy sell and currency postings", () => {
  it("emits balanced USD sell fill postings with SEC fee in sys.tax", () => {
    const secFees: UsFeeRuleParams = { buyFeeBps: 0, sellFeeBps: 0, secFeeSellPerMillion: 28 };
    const notional = 100_000;
    const expectedSecFee = 3;
    const outcome = internationalPolicy.fillPostings({
      accountId: USER_ACCOUNT,
      symbol: "AAPL.US",
      side: "sell",
      fill: { quantity: 10, price: 10_000 },
      order: { quantity: 10, filledQuantity: 0, holdPrice: null, heldCashRemaining: 0 },
      fees: secFees,
      lotSize: 1,
      availableOn: SETTLEMENT_DATE,
    });
    expect(outcome.fee).toBe(0);
    expect(outcome.tax).toBe(expectedSecFee);
    expect(outcome.cashReleased).toBe(0);
    expect(outcome.postings).toEqual(
      expect.arrayContaining([
        { accountId: USER_ACCOUNT, bucket: "cash.available", unit: "USD", amount: notional - expectedSecFee, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.tax", unit: "USD", amount: expectedSecFee, availableOn: null },
      ]),
    );
    expect(isBalanced(outcome.postings)).toBe(true);
  });

  it("uses the currency passed to internationalPolicyFor on cash legs", () => {
    const eurPolicy = internationalPolicyFor("EUR");
    const hold = eurPolicy.holdPostings({
      accountId: USER_ACCOUNT,
      symbol: "SAP.DE",
      side: "buy",
      quantity: 1,
      holdCash: 20_000,
    });
    expect(hold.map((entry) => entry.unit)).toEqual(["EUR", "EUR"]);
    expect(isBalanced(hold)).toBe(true);
  });
});
