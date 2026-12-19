import { describe, expect, it } from "vitest";

import { splitOutcome } from "./corporate-actions.js";
import { splitClawback } from "./split-clawback.js";

const US_HALF_SHARE_CENTS = 501;

// LSE prices are hundredths of a penny (divisor 100), TSE prices tenths of a yen (divisor 10), D3.
describe("split cash in the wallet's minor unit (BR-194, D3)", () => {
  it.each([
    { note: "US 3:2 on 3 shares at $10.01 pays half a share, 500.5 -> 501 cents", close: 1_001, divisor: 1, cash: 501 },
    { note: "LSE 3:2 on 3 shares at 1 234,50 p pays 617.25 -> 617 p", close: 123_450, divisor: 100, cash: 617 },
    { note: "LSE half a share at 1 234,90 p is 617.45 -> 617 p", close: 123_490, divisor: 100, cash: 617 },
    { note: "LSE half a share at 1 235,10 p is 617.55 -> 618 p", close: 123_510, divisor: 100, cash: 618 },
    { note: "TSE 3:2 on 3 shares at 2 834,5 yen pays 1 417.25 -> 1 417 yen", close: 28_345, divisor: 10, cash: 1_417 },
  ])("$note", ({ close, divisor, cash }) => {
    const outcome = splitOutcome({
      entitled: 3, available: 3, previousClose: close, ratioNumerator: 3, ratioDenominator: 2, priceDivisor: divisor,
    });
    expect(outcome).toEqual({ appliedDelta: 1, shortfall: 0, fractionalCash: cash });
  });

  it("defaults the divisor to 1 so VN and US callers keep their numbers", () => {
    expect(
      splitOutcome({ entitled: 3, available: 3, previousClose: 1_001, ratioNumerator: 3, ratioDenominator: 2 }).fractionalCash,
    ).toBe(US_HALF_SHARE_CENTS);
  });

  it.each([
    { note: "US 2 shares at $100.00", close: 10_000, divisor: 1, owed: 20_000 },
    { note: "LSE 2 shares at 1 234,55 p owe 2 469.1 -> 2 470 p", close: 123_455, divisor: 100, owed: 2_470 },
    { note: "TSE 2 shares at 2 834,3 yen owe 5 668.6 -> 5 669 yen", close: 28_343, divisor: 10, owed: 5_669 },
  ])("reverse-split clawback in minor units rounds up: $note", ({ close, divisor, owed }) => {
    expect(splitClawback({ shortfall: -2, exDateClose: close, cashAvailable: 1_000_000, priceDivisor: divisor })).toEqual({
      owed, debited: owed, uncovered: 0,
    });
  });

  it("refuses a non-positive divisor", () => {
    expect(() => splitClawback({ shortfall: -1, exDateClose: 1, cashAvailable: 0, priceDivisor: 0 })).toThrow(/divisor/);
  });
});
