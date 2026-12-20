import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema, type OrderType, type SessionPhase } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  buildRuleSet,
  FillAboveHoldPriceError,
  intlMarketPolicyFor,
  type IntlMarketOrderCheckInput,
  isBalanced,
  notionalMinorUnits,
  type TradableInstrument,
} from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(resolve(CONTRACTS_DIR, "market-rules/seed.json"), "utf8")));
const rules = buildRuleSet(seed, "2031-03-03");

const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const SAP: TradableInstrument = { symbol: "SAP.DE", kind: "stock", exchange: "XETRA", status: "listed" };
const SAP_PRICE = 21_055;
const CASH = 10_000_000;
const SHARES = 10;
const OVERSIZED_QUANTITY = 9_000_000_000_000;
const BPS = 10_000;
const HOLD_SLACK = 5;

function input(overrides: Partial<IntlMarketOrderCheckInput> & { type?: OrderType; phase?: SessionPhase } = {}): IntlMarketOrderCheckInput {
  const type = overrides.type ?? "LO";
  return {
    draft: { side: "buy", type, quantity: 1, limitPrice: type === "LO" ? SAP_PRICE : null },
    instrument: SAP,
    phase: overrides.phase ?? "CONT",
    limits: { ref: SAP_PRICE },
    rules,
    balances: { cashAvailable: CASH, positionAvailable: SHARES },
    ...overrides,
  };
}

const xetra = intlMarketPolicyFor({ market: "xetra", symbol: "SAP.DE" });

describe("EU/TSE policy guards", () => {
  it("is an international policy in the market's currency that allows stocks and ETFs only", () => {
    expect(xetra).toMatchObject({ kind: "international", cashUnit: "EUR" });
    expect(intlMarketPolicyFor({ market: "tse", symbol: "7203.T" }).cashUnit).toBe("JPY");
    expect(xetra.allowsInstrument("etf")).toBe(true);
    expect(xetra.allowsInstrument("cw")).toBe(false);
  });

  it.each([
    { name: "a suspended instrument", instrument: { ...SAP, status: "suspended" as const } },
    { name: "a warrant", instrument: { ...SAP, kind: "cw" as const } },
  ])("rejects $name as not tradable", ({ instrument }) => {
    expect(xetra.checkOrder(input({ instrument }))).toEqual({
      ok: false,
      code: "ORDER_INSTRUMENT_NOT_TRADABLE",
      detail: "Instrument SAP.DE is not tradable.",
    });
  });

  it("rejects orders outside the continuous session", () => {
    expect(xetra.checkOrder(input({ phase: "ATO" }))).toEqual({
      ok: false,
      code: "ORDER_SESSION_CLOSED",
      detail: "International session is closed in phase ATO.",
    });
  });

  it("rejects order types other than LO and MKT", () => {
    expect(xetra.checkOrder(input({ draft: { side: "buy", type: "ATC", quantity: 1, limitPrice: null } }))).toEqual({
      ok: false,
      code: "ORDER_TYPE_PHASE_MISMATCH",
      detail: "Order type ATC is not allowed for international orders.",
    });
  });

});

describe("EU/TSE policy price and size guards", () => {
  it("rejects a MKT order without a tradable reference price", () => {
    expect(xetra.checkOrder(input({ type: "MKT", limits: { ref: 0 } }))).toEqual({
      ok: false,
      code: "ORDER_PRICE_OUT_OF_BAND",
      detail: "Reference price 0 is not a tradable price.",
    });
  });

  it("rejects an LO without a positive limit price", () => {
    expect(xetra.checkOrder(input({ draft: { side: "buy", type: "LO", quantity: 1, limitPrice: null } }))).toEqual({
      ok: false,
      code: "ORDER_PRICE_TICK_INVALID",
      detail: "Limit price is required for LO orders.",
    });
  });

  it("turns a hold past 2^53 into an unaffordable order, not a crash", () => {
    const result = xetra.checkOrder(input({ draft: { side: "buy", type: "LO", quantity: OVERSIZED_QUANTITY, limitPrice: SAP_PRICE } }));
    expect(result).toEqual({
      ok: false,
      code: "ORDER_CASH_INSUFFICIENT",
      detail: `Order value ${String(OVERSIZED_QUANTITY)} × ${String(SAP_PRICE)} exceeds the largest supported amount.`,
    });
  });

  it("sells up to the available position and holds no cash", () => {
    const sell = (quantity: number) => xetra.checkOrder(input({ draft: { side: "sell", type: "LO", quantity, limitPrice: SAP_PRICE } }));
    expect(sell(SHARES)).toEqual({ ok: true, holdPrice: null, holdCash: 0 });
    expect(sell(SHARES + 1)).toEqual({
      ok: false,
      code: "ORDER_POSITION_INSUFFICIENT",
      detail: `Available shares ${String(SHARES)} is less than ${String(SHARES + 1)}.`,
    });
  });
});

describe("EU/TSE fill guards", () => {
  const fees = rules.intl.xetra.fees;
  const baseFill = {
    accountId: ACCOUNT,
    symbol: "SAP.DE",
    side: "buy" as const,
    fees,
    lotSize: 1,
    availableOn: "2031-03-05",
  };

  it("refuses a buy fill above the hold price or without one", () => {
    const order = { quantity: 2, filledQuantity: 0, holdPrice: SAP_PRICE, heldCashRemaining: CASH };
    expect(() => xetra.fillPostings({ ...baseFill, fill: { quantity: 1, price: SAP_PRICE + 1 }, order })).toThrow(FillAboveHoldPriceError);
    expect(() => xetra.fillPostings({ ...baseFill, fill: { quantity: 1, price: SAP_PRICE }, order: { ...order, holdPrice: null } })).toThrow(FillAboveHoldPriceError);
  });

  it("a partial buy fill releases one fill's hold; the completing fill releases the rest", () => {
    const cost = notionalMinorUnits({ quantity: 1, price: SAP_PRICE, divisor: 1, rounding: "up" });
    const perShareHold = cost + Math.ceil((cost * fees.buyFeeBps) / BPS);
    const held = perShareHold + perShareHold + HOLD_SLACK;
    const partial = xetra.fillPostings({ ...baseFill, fill: { quantity: 1, price: SAP_PRICE }, order: { quantity: 2, filledQuantity: 0, holdPrice: SAP_PRICE, heldCashRemaining: held } });
    expect(partial.cashReleased).toBe(perShareHold);
    const last = xetra.fillPostings({ ...baseFill, fill: { quantity: 1, price: SAP_PRICE }, order: { quantity: 2, filledQuantity: 1, holdPrice: SAP_PRICE, heldCashRemaining: held - perShareHold } });
    expect(last.cashReleased).toBe(held - perShareHold);
    expect(isBalanced(partial.postings) && isBalanced(last.postings)).toBe(true);
  });

});

describe("EU/TSE fill rounding and currency", () => {
  const fees = rules.intl.xetra.fees;
  const baseFill = {
    accountId: ACCOUNT,
    symbol: "SAP.DE",
    side: "buy" as const,
    fees,
    lotSize: 1,
    availableOn: "2031-03-05",
  };

  it("sell proceeds round down to the minor unit", () => {
    const lse = intlMarketPolicyFor({ market: "lse", symbol: "VOD.L" });
    const outcome = lse.fillPostings({
      ...baseFill,
      side: "sell",
      symbol: "VOD.L",
      fees: rules.intl.lse.fees,
      fill: { quantity: 1, price: 5_055 },
      order: { quantity: 1, filledQuantity: 0, holdPrice: null, heldCashRemaining: 0 },
    });
    expect(outcome.postings).toContainEqual(expect.objectContaining({ bucket: "sys.market", unit: "GBP", amount: -50 }));
  });

  it("release and hold postings use the market's currency", () => {
    expect(xetra.holdPostings({ accountId: ACCOUNT, symbol: "SAP.DE", side: "buy", quantity: 1, holdCash: 100 })).toContainEqual(
      expect.objectContaining({ bucket: "cash.held", unit: "EUR", amount: 100 }),
    );
    expect(xetra.releasePostings({ accountId: ACCOUNT, symbol: "SAP.DE", side: "buy", heldCashRemaining: 7, unfilledQuantity: 1 })).toContainEqual(
      expect.objectContaining({ bucket: "cash.available", unit: "EUR", amount: 7 }),
    );
  });

  it("FTT is not charged when the flag is absent", () => {
    const paris = intlMarketPolicyFor({ market: "paris", symbol: "MC.PA" });
    const outcome = paris.fillPostings({
      ...baseFill,
      symbol: "MC.PA",
      fees: rules.intl.paris.fees,
      fill: { quantity: 1, price: 65_000 },
      order: { quantity: 1, filledQuantity: 0, holdPrice: 65_000, heldCashRemaining: CASH },
    });
    expect(outcome.tax).toBe(0);
  });
});
