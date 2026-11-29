import { describe, expect, it } from "vitest";

import { requireCashPerShare, requireRatio } from "./corporate-action-terms.js";

const CASH_PER_SHARE = 1500;

describe("corporate action terms", () => {
  it("returns the cash per share of a cash dividend", () => {
    expect(requireCashPerShare({ id: 7, cash_per_share: CASH_PER_SHARE })).toBe(CASH_PER_SHARE);
  });

  it("throws instead of crediting zero when a cash dividend has no cash_per_share", () => {
    expect(() => requireCashPerShare({ id: 7, cash_per_share: null })).toThrow(
      "Cash dividend action 7 is missing cash_per_share",
    );
  });

  it("returns the ratio of a stock action", () => {
    expect(requireRatio({ id: 8, ratio_numerator: 3, ratio_denominator: 20 })).toEqual({
      numerator: 3,
      denominator: 20,
    });
  });

  it.each([
    { ratio_numerator: null, ratio_denominator: 20 },
    { ratio_numerator: 3, ratio_denominator: null },
  ])("throws instead of using 0/1 when a stock action ratio is incomplete (%o)", (ratio) => {
    expect(() => requireRatio({ id: 8, ...ratio })).toThrow(
      "Stock action 8 is missing ratio_numerator/ratio_denominator",
    );
  });
});
