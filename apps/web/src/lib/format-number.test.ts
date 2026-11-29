import { describe, expect, it } from "vitest";
import { createScaledPriceFormatter } from "./format-number";

describe("createScaledPriceFormatter", () => {
  it.each([
    { priceScale: 1, value: 13_910, expected: "1.391,0" },
    { priceScale: 1, value: 13_005, expected: "1.300,5" },
    { priceScale: 0, value: 44_500, expected: "44.500" },
  ])("scale $priceScale: $value reads $expected", ({ priceScale, value, expected }) => {
    expect(createScaledPriceFormatter(priceScale)(value)).toBe(expected);
  });
});
