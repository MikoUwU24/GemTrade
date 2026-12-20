import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema, type OrderSide, type OrderType } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  buildRuleSet,
  type IntlMarketLimits,
  intlMarketPolicyFor,
  type IntlRuleMarket,
  isBalanced,
  type OrderCheckResult,
  type TradableInstrument,
} from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(resolve(CONTRACTS_DIR, "market-rules/seed.json"), "utf8")));
const rules = buildRuleSet(seed, "2031-03-03");

const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const GENEROUS_CASH = 1_000_000_000;
const GENEROUS_SHARES = 1_000;

const INSTRUMENTS: Record<IntlRuleMarket, TradableInstrument> = {
  xetra: { symbol: "SAP.DE", kind: "stock", exchange: "XETRA", status: "listed" },
  lse: { symbol: "VOD.L", kind: "stock", exchange: "LSE", status: "listed" },
  paris: { symbol: "MC.PA", kind: "stock", exchange: "EPA", status: "listed" },
  tse: { symbol: "7203.T", kind: "stock", exchange: "TSE", status: "listed" },
};

// 7203.T: previous close 2 500 ¥ → limit 500 ¥ → band 2 000–3 000 ¥ (tenths of a yen).
const TSE_BAND: IntlMarketLimits = { ref: 25_000, ceiling: 30_000, floor: 20_000 };

interface CheckCase {
  readonly market: IntlRuleMarket;
  readonly side?: OrderSide;
  readonly type?: OrderType;
  readonly quantity: number;
  readonly limitPrice?: number | null;
  readonly limits?: IntlMarketLimits;
  readonly ftt?: boolean;
  readonly cash?: number;
  readonly instrument?: TradableInstrument;
}

function check(input: CheckCase): OrderCheckResult {
  const type = input.type ?? "LO";
  return intlMarketPolicyFor({ market: input.market, symbol: (input.instrument ?? INSTRUMENTS[input.market]).symbol, ftt: input.ftt }).checkOrder({
    draft: { side: input.side ?? "buy", type, quantity: input.quantity, limitPrice: type === "MKT" ? null : (input.limitPrice ?? null) },
    instrument: input.instrument ?? INSTRUMENTS[input.market],
    phase: "CONT",
    limits: input.limits ?? { ref: input.limitPrice ?? 1 },
    rules,
    balances: { cashAvailable: input.cash ?? GENEROUS_CASH, positionAvailable: GENEROUS_SHARES },
  });
}

function fill(input: { market: IntlRuleMarket; side: OrderSide; quantity: number; price: number; ftt?: boolean; instrument?: TradableInstrument }) {
  const policy = intlMarketPolicyFor({ market: input.market, symbol: (input.instrument ?? INSTRUMENTS[input.market]).symbol, ftt: input.ftt });
  const { rules: marketRules, fees } = rules.intl[input.market];
  return policy.fillPostings({
    accountId: ACCOUNT,
    symbol: (input.instrument ?? INSTRUMENTS[input.market]).symbol,
    side: input.side,
    fill: { quantity: input.quantity, price: input.price },
    order: { quantity: input.quantity, filledQuantity: 0, holdPrice: input.price, heldCashRemaining: GENEROUS_CASH },
    fees,
    lotSize: marketRules.lotSize,
    availableOn: "2031-03-05",
  });
}

describe("TSE order checks (D9, BR-181)", () => {
  it("RFE2: 150 shares of 7203.T are not a multiple of the 100-share lot; 100 are", () => {
    expect(check({ market: "tse", quantity: 150, limitPrice: 28_340, limits: TSE_BAND })).toMatchObject({ ok: false, code: "ORDER_QUANTITY_LOT_INVALID" });
    expect(check({ market: "tse", quantity: 100, limitPrice: 28_340, limits: TSE_BAND })).toMatchObject({ ok: true });
  });

  it("RFE3: an LO at the 3 000 ¥ ceiling is accepted; 3 005 ¥ and 1 999 ¥ are out of band", () => {
    expect(check({ market: "tse", quantity: 100, limitPrice: 30_000, limits: TSE_BAND })).toMatchObject({ ok: true });
    expect(check({ market: "tse", quantity: 100, limitPrice: 30_050, limits: TSE_BAND })).toMatchObject({ ok: false, code: "ORDER_PRICE_OUT_OF_BAND" });
    expect(check({ market: "tse", quantity: 100, limitPrice: 19_990, limits: TSE_BAND })).toMatchObject({ ok: false, code: "ORDER_PRICE_OUT_OF_BAND" });
  });

  it("rejects a TSE order when no previous close gives a band", () => {
    expect(check({ market: "tse", quantity: 100, limitPrice: 28_340, limits: { ref: 28_340 } })).toMatchObject({ ok: false, code: "ORDER_PRICE_LIMITS_UNAVAILABLE" });
  });

  it("a TSE MKT buy of 100 holds at the ceiling: 300 000 ¥ + 300 ¥ fee", () => {
    expect(check({ market: "tse", type: "MKT", quantity: 100, limits: TSE_BAND })).toEqual({ ok: true, holdPrice: 30_000, holdCash: 300_300 });
  });

  it("2 834,3 ¥ is off the 1-yen tick: use 2 834 or 2 835", () => {
    expect(check({ market: "tse", quantity: 100, limitPrice: 28_343, limits: TSE_BAND })).toMatchObject({
      ok: false,
      code: "ORDER_PRICE_TICK_INVALID",
      detail: expect.stringContaining("use 28340 or 28350"),
    });
  });

  it("a TSE LO of 100 at 2 834 ¥ holds 283 400 ¥ + 284 ¥ fee", () => {
    expect(check({ market: "tse", quantity: 100, limitPrice: 28_340, limits: TSE_BAND })).toEqual({ ok: true, holdPrice: 28_340, holdCash: 283_684 });
  });
});

describe("EU holds, fees and taxes (D3, D8, E3)", () => {
  it("RFE1: 10 VOD.L at 1 234,50 p hold 10 × (1 235 + 2 fee + 7 stamp duty) pence", () => {
    expect(check({ market: "lse", quantity: 10, limitPrice: 123_450 })).toEqual({ ok: true, holdPrice: 123_450, holdCash: 12_440 });
  });

  it("RFE5: FTT is held on a flagged MC.PA buy only; XETRA never pays it", () => {
    expect(check({ market: "paris", quantity: 10, limitPrice: 65_000, ftt: true })).toMatchObject({ holdCash: 653_250 });
    expect(check({ market: "paris", quantity: 10, limitPrice: 65_000, ftt: false })).toMatchObject({ holdCash: 650_650 });
    expect(check({ market: "xetra", quantity: 10, limitPrice: 65_000, ftt: true })).toMatchObject({ holdCash: 650_650 });
  });

  it("an XETRA MKT buy holds at ref + 5 %", () => {
    expect(check({ market: "xetra", type: "MKT", quantity: 1, limits: { ref: 21_055 } })).toMatchObject({ ok: true, holdPrice: 22_108 });
  });

  it("rejects a buy the wallet cannot cover", () => {
    expect(check({ market: "lse", quantity: 10, limitPrice: 123_450, cash: 12_439 })).toMatchObject({ ok: false, code: "ORDER_CASH_INSUFFICIENT" });
  });

  it("rejects an instrument listed on another market's exchange", () => {
    const result = intlMarketPolicyFor({ market: "xetra", symbol: "SAP.DE" }).checkOrder({
      draft: { side: "buy", type: "LO", quantity: 1, limitPrice: 100 },
      instrument: INSTRUMENTS.lse,
      phase: "CONT",
      limits: { ref: 100 },
      rules,
      balances: { cashAvailable: GENEROUS_CASH, positionAvailable: 0 },
    });
    expect(result).toMatchObject({ ok: false, code: "ORDER_INSTRUMENT_NOT_TRADABLE" });
  });
});

describe("EU and TSE fills (E3)", () => {
  it("an LSE buy fill posts cost 12 345 p, fee 13 p and stamp duty 62 p, balanced", () => {
    const outcome = fill({ market: "lse", side: "buy", quantity: 10, price: 123_450 });
    expect({ fee: outcome.fee, tax: outcome.tax }).toEqual({ fee: 13, tax: 62 });
    expect(outcome.postings).toContainEqual(expect.objectContaining({ bucket: "sys.market", unit: "GBP", amount: 12_345 }));
    expect(outcome.postings).toContainEqual(expect.objectContaining({ bucket: "sys.tax", unit: "GBP", amount: 62 }));
    expect(isBalanced(outcome.postings)).toBe(true);
  });

  it("RFE5: sells pay no buy tax — LSE and flagged Paris", () => {
    const lse = fill({ market: "lse", side: "sell", quantity: 10, price: 123_450 });
    expect({ fee: lse.fee, tax: lse.tax }).toEqual({ fee: 13, tax: 0 });
    expect(lse.postings).toContainEqual(expect.objectContaining({ bucket: "cash.available", unit: "GBP", amount: 12_332 }));
    expect(fill({ market: "paris", side: "sell", quantity: 10, price: 65_000, ftt: true }).tax).toBe(0);
  });

  it("a TSE buy fill debits yen from tenths of a yen", () => {
    const outcome = fill({ market: "tse", side: "buy", quantity: 100, price: 28_340 });
    expect(outcome.postings).toContainEqual(expect.objectContaining({ bucket: "sys.market", unit: "JPY", amount: 283_400 }));
    expect(outcome).toMatchObject({ fee: 284 });
  });
});

describe("LSE lines that trade in USD or EUR (BR-172, BR-181)", () => {
  const COMPASS: TradableInstrument = { symbol: "CPG.L", kind: "stock", exchange: "LSE", status: "listed" };

  it("10 CPG.L at 36.33 $ hold 10 × (3 633 + 4 fee + 19 stamp duty) cents", () => {
    expect(check({ market: "lse", instrument: COMPASS, quantity: 10, limitPrice: 3633 })).toEqual({ ok: true, holdPrice: 3633, holdCash: 36_560 });
  });

  it("books the fill in the USD wallet, never in pounds", () => {
    const { postings } = fill({ market: "lse", instrument: COMPASS, side: "buy", quantity: 10, price: 3633 });
    const units = new Set(postings.map((posting) => posting.unit));
    expect(units).toEqual(new Set(["CPG.L", "USD"]));
  });

  it("uses the wallet of the symbol's currency", () => {
    expect(intlMarketPolicyFor({ market: "lse", symbol: "MTLN.L" }).cashUnit).toBe("EUR");
    expect(intlMarketPolicyFor({ market: "lse", symbol: "VOD.L" }).cashUnit).toBe("GBP");
  });
});
