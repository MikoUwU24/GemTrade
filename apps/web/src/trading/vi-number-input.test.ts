import type { Currency } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { parseMoneyInput, parsePriceInput, parseQuantityInput } from "./vi-number-input";

const SCALE_TWO = 2;

describe("parsePriceInput (vi-VN, scaled by priceScale)", () => {
  it.each([
    { raw: "44.500", priceScale: 0, expected: 44_500 },
    { raw: "44500", priceScale: 0, expected: 44_500 },
    { raw: "1.300,0", priceScale: 1, expected: 13_000 },
    { raw: "1.300,5", priceScale: 1, expected: 13_005 },
    { raw: "1300,5", priceScale: 1, expected: 13_005 },
    { raw: "1300.5", priceScale: 1, expected: 13_005 },
    { raw: "1.300", priceScale: 1, expected: 13_000 },
    { raw: " 45.000 ", priceScale: 0, expected: 45_000 },
    { raw: "338,65", priceScale: SCALE_TWO, expected: 33_865 },
    { raw: "1.234,5", priceScale: SCALE_TWO, expected: 123_450 },
    { raw: "1.000,00", priceScale: SCALE_TWO, expected: 100_000 },
    { raw: "338.65", priceScale: SCALE_TWO, expected: 33_865 },
  ])("$raw at scale $priceScale -> $expected", ({ raw, priceScale, expected }) => {
    expect(parsePriceInput(raw, priceScale)).toBe(expected);
  });

  it.each([
    { raw: "", priceScale: 0 },
    { raw: "abc", priceScale: 0 },
    { raw: "44,5", priceScale: 0 },
    { raw: "1.300,05", priceScale: 1 },
    { raw: "1.30.0", priceScale: 1 },
    { raw: "338.65.1", priceScale: SCALE_TWO },
    { raw: "0", priceScale: 0 },
    { raw: "-100", priceScale: 0 },
  ])("$raw at scale $priceScale is rejected", ({ raw, priceScale }) => {
    expect(parsePriceInput(raw, priceScale)).toBeNull();
  });
});

describe("parseMoneyInput (vi-VN by currency minor digits)", () => {
  it.each<{ raw: string; currency: Currency; expected: number | null }>([
    { raw: "338,65", currency: "USD", expected: 33_865 },
    { raw: "1.234,5", currency: "USD", expected: 123_450 },
    { raw: "1.000,00", currency: "USD", expected: 100_000 },
    { raw: "338.65.1", currency: "USD", expected: null },
    { raw: "15.000", currency: "JPY", expected: 15_000 },
    { raw: "150,5", currency: "JPY", expected: null },
    { raw: "44.500", currency: "VND", expected: 44_500 },
  ])("$raw ($currency) -> $expected", ({ raw, currency, expected }) => {
    expect(parseMoneyInput(raw, currency)).toBe(expected);
  });
});

describe("parseQuantityInput (vi-VN integer)", () => {
  it.each([
    { raw: "1.000", expected: 1000 },
    { raw: "100", expected: 100 },
    { raw: "10.000", expected: 10_000 },
  ])("$raw -> $expected", ({ raw, expected }) => {
    expect(parseQuantityInput(raw)).toBe(expected);
  });

  it.each([["100abc"], ["1,5"], ["1.00"], [""], ["0"]])("%s is rejected", (raw) => {
    expect(parseQuantityInput(raw)).toBeNull();
  });
});
