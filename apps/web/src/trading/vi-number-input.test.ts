import { describe, expect, it } from "vitest";
import { parsePriceInput, parseQuantityInput } from "./vi-number-input";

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
  ])("$raw at scale $priceScale -> $expected", ({ raw, priceScale, expected }) => {
    expect(parsePriceInput(raw, priceScale)).toBe(expected);
  });

  it.each([
    { raw: "", priceScale: 0 },
    { raw: "abc", priceScale: 0 },
    { raw: "44,5", priceScale: 0 },
    { raw: "1.300,05", priceScale: 1 },
    { raw: "1.30.0", priceScale: 1 },
    { raw: "0", priceScale: 0 },
    { raw: "-100", priceScale: 0 },
  ])("$raw at scale $priceScale is rejected", ({ raw, priceScale }) => {
    expect(parsePriceInput(raw, priceScale)).toBeNull();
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
