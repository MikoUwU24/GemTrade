import { readFileSync } from "node:fs";

import { INTERNATIONAL_MARKETS, type InternationalMarket, quoteUnitsOf } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { type MinorRounding, notionalMinorUnits } from "./international-money.js";

const LSE_TEN_SHARES_PENCE = 12_345;
const LARGE_NOTIONAL_PENCE = 810_000_000_000_000;

interface NotionalCase {
  readonly market: InternationalMarket;
  readonly quantity: number;
  readonly price: number;
  readonly rounding: MinorRounding;
  readonly expected: number;
}

// Shared with data/tests/test_international_markets.py (RFE10).
const CASES = JSON.parse(
  readFileSync(new URL("../fixtures/international/notional.json", import.meta.url), "utf8"),
) as readonly NotionalCase[];

describe("notionalMinorUnits (D3, BR-172)", () => {
  it.each(CASES)(
    "RFE1: $market $quantity × $price rounds $rounding to $expected minor units",
    ({ market, quantity, price, rounding, expected }) => {
      const { priceDivisor } = INTERNATIONAL_MARKETS[market];
      expect(notionalMinorUnits({ quantity, price, divisor: priceDivisor, rounding })).toBe(expected);
    },
  );

  it("LSE: 10 shares at 1 234,50 p cost 12 345 pence, not 1 234 500", () => {
    expect(notionalMinorUnits({ quantity: 10, price: 123_450, divisor: INTERNATIONAL_MARKETS.lse.priceDivisor, rounding: "up" })).toBe(LSE_TEN_SHARES_PENCE);
  });

  it("rejects zero, negative and fractional divisors and non-integer inputs, naming the bad value", () => {
    expect(() => notionalMinorUnits({ quantity: 1, price: 1, divisor: 0, rounding: "up" })).toThrow("notional divisor must be a positive integer (got 0)");
    expect(() => notionalMinorUnits({ quantity: 1, price: 1, divisor: -1, rounding: "up" })).toThrow("(got -1)");
    expect(() => notionalMinorUnits({ quantity: 1, price: 1, divisor: 2.5, rounding: "up" })).toThrow("(got 2.5)");
    expect(() => notionalMinorUnits({ quantity: 1.5, price: 1, divisor: 1, rounding: "up" })).toThrow("notionalQuantity must be a safe integer");
    expect(() => notionalMinorUnits({ quantity: 1, price: 1.5, divisor: 1, rounding: "up" })).toThrow("notionalPrice must be a safe integer");
  });

  it("names the result when it passes 2^53 minor units", () => {
    expect(() => notionalMinorUnits({ quantity: Number.MAX_SAFE_INTEGER, price: Number.MAX_SAFE_INTEGER, divisor: 1, rounding: "down" })).toThrow(
      "notionalMinorUnits must be a safe integer",
    );
  });

  it("stays exact past 2^53 for the intermediate product", () => {
    expect(notionalMinorUnits({ quantity: 9_000_000, price: 9_000_000_000, divisor: 100, rounding: "down" })).toBe(LARGE_NOTIONAL_PENCE);
  });
});

// Shared with data/tests/test_international_markets.py.
const QUOTE_UNITS = JSON.parse(
  readFileSync(new URL("../fixtures/international/quote-units.json", import.meta.url), "utf8"),
) as readonly { readonly symbol: string; readonly currency: string; readonly priceDivisor: number }[];

describe("quoteUnitsOf (BR-172)", () => {
  it.each(QUOTE_UNITS)("$symbol trades in $currency with divisor $priceDivisor", ({ symbol, currency, priceDivisor }) => {
    expect(quoteUnitsOf(symbol)).toEqual({ currency, priceDivisor });
  });

  it("refuses a VN symbol", () => {
    expect(() => quoteUnitsOf("FPT")).toThrow(RangeError);
  });
});
