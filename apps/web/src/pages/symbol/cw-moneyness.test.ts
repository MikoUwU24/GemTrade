import { describe, expect, it } from "vitest";

import { cwMoneyness } from "./cw-moneyness";

const UNDERLYING_ITM = 30_000;
const EXERCISE_PRICE = 28_000;
const UNDERLYING_OTM = 25_000;

describe("cwMoneyness", () => {
  it("classifies call CW as ITM when underlying > exercise, ATM when equal, and OTM when lower", () => {
    expect(cwMoneyness({ underlyingPx: UNDERLYING_ITM, exercisePrice: EXERCISE_PRICE })).toBe("ITM");
    expect(cwMoneyness({ underlyingPx: EXERCISE_PRICE, exercisePrice: EXERCISE_PRICE })).toBe("ATM");
    expect(cwMoneyness({ underlyingPx: UNDERLYING_OTM, exercisePrice: EXERCISE_PRICE })).toBe("OTM");
  });
});
