import { describe, expect, it } from "vitest";

import { problemCodeSchema } from "./market.js";
import {
  BENCHMARK_SYMBOLS,
  PERFORMANCE_RANGES,
  performanceMetricsSchema,
  performanceQuerySchema,
  performanceResultSchema,
  RISK_FREE_RATE_ANNUAL,
} from "./performance.js";

const EXPECTED_RISK_FREE_RATE = 0.05;
const EMPTY_METRICS = {
  twr: null,
  maxDrawdown: null,
  volatility: null,
  sharpe: null,
  beta: null,
  alpha: null,
};

describe("performance metrics contracts", () => {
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

describe("performance API contracts", () => {
  it("exports supported performance ranges and benchmark symbols", () => {
    expect(PERFORMANCE_RANGES).toEqual(["1w", "1m", "3m", "6m", "ytd", "1y", "all"]);
    expect(BENCHMARK_SYMBOLS).toEqual(["VNINDEX", "VN30", "HNXINDEX"]);
  });

  it("applies defaults to performanceQuerySchema and rejects invalid values", () => {
    expect(performanceQuerySchema.parse({})).toEqual({
      account: "base",
      range: "1m",
      benchmark: "VNINDEX",
    });
    expect(
      performanceQuerySchema.parse({ account: "combined", range: "ytd", benchmark: "VN30" }),
    ).toEqual({
      account: "combined",
      range: "ytd",
      benchmark: "VN30",
    });
    expect(performanceQuerySchema.safeParse({ account: "other" }).success).toBe(false);
    expect(performanceQuerySchema.safeParse({ range: "2w" }).success).toBe(false);
    expect(performanceQuerySchema.safeParse({ benchmark: "SP500" }).success).toBe(false);
  });

});

describe("performance international contracts", () => {
  it("accepts the international account scope and the optional USD block", () => {
    expect(performanceQuerySchema.parse({ account: "international" }).account).toBe("international");
    const result = {
      currency: "USD",
      range: "1m",
      from: null,
      to: null,
      series: [],
      metrics: EMPTY_METRICS,
      international: {
        benchmarkSymbol: "GSPC.US",
        benchmarkNote: "S&P 500 tính bằng USD",
        navUsdCents: 1_000_000,
        dailyPnlUsdCents: -250,
        allocationByMarket: [{ key: "us", valueUsdCents: 600_000 }],
        allocationByCurrency: [{ key: "USD", valueUsdCents: 1_000_000 }],
      },
    };
    expect(performanceResultSchema.parse(result)).toEqual(result);
  });
});

describe("performance result contracts", () => {
  it("validates performanceResultSchema and problemCodeSchema", () => {
    const emptyResult = {
      currency: "VND",
      range: "1m",
      from: null,
      to: null,
      series: [],
      metrics: EMPTY_METRICS,
    };
    expect(performanceResultSchema.parse(emptyResult)).toEqual(emptyResult);

    const populated = {
      currency: "VND",
      range: "1w",
      from: "2030-05-01",
      to: "2030-05-02",
      series: [
        { date: "2030-05-01", portfolio: 100, benchmark: 100 },
        { date: "2030-05-02", portfolio: 102.5, benchmark: null },
      ],
      metrics: { ...EMPTY_METRICS, twr: 0.025, maxDrawdown: 0 },
    };
    expect(performanceResultSchema.parse(populated)).toEqual(populated);
    expect(problemCodeSchema.parse("PERFORMANCE_DATA_MISSING")).toBe("PERFORMANCE_DATA_MISSING");
  });
});
