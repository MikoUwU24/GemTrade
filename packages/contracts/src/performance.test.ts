import { describe, expect, it } from "vitest";

import { performanceMetricsSchema, RISK_FREE_RATE_ANNUAL } from "./performance.js";

const EXPECTED_RISK_FREE_RATE = 0.05;

describe("performance contracts", () => {
  it("exports the BR-90 default annual risk-free rate", () => {
    expect(RISK_FREE_RATE_ANNUAL).toBe(EXPECTED_RISK_FREE_RATE);
  });

  it("accepts finite metric values and nulls", () => {
    const valid = {
      twr: 0.125,
      maxDrawdown: 0.2,
      volatility: 0.18,
      sharpe: 1.4,
      beta: null,
      alpha: 0.03,
    };
    expect(performanceMetricsSchema.parse(valid)).toEqual(valid);
  });

  it("rejects non-finite numbers such as NaN and Infinity", () => {
    const base = {
      twr: 0,
      maxDrawdown: 0,
      volatility: null,
      sharpe: null,
      beta: null,
      alpha: null,
    };
    expect(performanceMetricsSchema.safeParse({ ...base, twr: Number.NaN }).success).toBe(false);
    expect(
      performanceMetricsSchema.safeParse({ ...base, sharpe: Number.POSITIVE_INFINITY }).success,
    ).toBe(false);
  });
});
