import { describe, expect, it } from "vitest";

import {
  BACKTEST_DAILY_RUNS,
  BACKTEST_DISCLAIMER,
  BACKTEST_KEEP_RESULTS,
  BACKTEST_MAX_SYMBOLS,
  BACKTEST_MAX_YEARS,
  backtestCreateResponseSchema,
  backtestMetricsSchema,
  backtestResultSchema,
  backtestRunDetailSchema,
  backtestRunSummarySchema,
  backtestSpecSchema,
  backtestUniverseSchema,
} from "./backtest.js";

const EXPECTED_MAX_YEARS = 10;
const EXPECTED_MAX_SYMBOLS = 100;
const EXPECTED_DAILY_RUNS = 10;
const EXPECTED_KEEP_RESULTS = 20;
const DEFAULT_POSITION_PCT_NAV = 0.1;
const DEFAULT_MAX_POSITIONS = 10;
const DEFAULT_INITIAL_CASH = 1_000_000_000;
const SAMPLE_TRADE_COUNT = 10;
const SAMPLE_UUID = "11111111-1111-4111-8111-111111111111";
const SAMPLE_CREATED_AT = "2026-12-07T04:00:00.000Z";

const PRICE_ABOVE_SMA_CLAUSE = {
  left: { kind: "price" as const },
  op: "crosses_above" as const,
  right: { kind: "indicator" as const, params: { id: "sma" as const, n: 20 } },
};

const RSI_BELOW_30_CLAUSE = {
  left: { kind: "indicator" as const, params: { id: "rsi" as const, n: 14 } },
  op: "<" as const,
  right: { kind: "const" as const, value: 30 },
};

const VOLUME_ABOVE_MA_CLAUSE = {
  left: { kind: "volume" as const },
  op: ">" as const,
  right: { kind: "indicator" as const, params: { id: "volumeMa" as const, n: 20 } },
};

const CHANGE_PCT_POSITIVE_CLAUSE = {
  left: { kind: "changePct" as const },
  op: ">=" as const,
  right: { kind: "const" as const, value: 2 },
};

const VALID_SPEC = {
  universe: { kind: "symbol" as const, symbol: "fpt" },
  from: "2020-01-01",
  to: "2025-01-01",
  entry: [PRICE_ABOVE_SMA_CLAUSE],
};

const FOUR_CLAUSES = [
  PRICE_ABOVE_SMA_CLAUSE,
  RSI_BELOW_30_CLAUSE,
  VOLUME_ABOVE_MA_CLAUSE,
  CHANGE_PCT_POSITIVE_CLAUSE,
];

const SAMPLE_METRICS = {
  twr: 0.15,
  maxDrawdown: -0.08,
  volatility: 0.18,
  sharpe: 1.2,
  beta: 0.9,
  alpha: 0.04,
  winRate: 0.6,
  avgTradePnl: 12_500_000,
  tradeCount: SAMPLE_TRADE_COUNT,
};

const SAMPLE_RESULT = {
  equity: [{ date: "2025-01-02", equity: 1_050_000_000, benchmark: 1250.5 }],
  trades: [
    {
      symbol: "FPT",
      entryDate: "2025-01-02",
      exitDate: "2025-01-10",
      entryPrice: 100_000,
      exitPrice: 110_000,
      quantity: 1000,
      pnl: 9_600_000,
      pnlPct: 0.096,
      fee: 290_000,
      tax: 110_000,
      exitReason: "signal" as const,
    },
  ],
  metrics: SAMPLE_METRICS,
  disclaimer: BACKTEST_DISCLAIMER,
};

describe("backtest constants", () => {
  it("exports BR-103..106 limits and Vietnamese disclaimer with adjusted-price note", () => {
    expect(BACKTEST_MAX_YEARS).toBe(EXPECTED_MAX_YEARS);
    expect(BACKTEST_MAX_SYMBOLS).toBe(EXPECTED_MAX_SYMBOLS);
    expect(BACKTEST_DAILY_RUNS).toBe(EXPECTED_DAILY_RUNS);
    expect(BACKTEST_KEEP_RESULTS).toBe(EXPECTED_KEEP_RESULTS);
    expect(BACKTEST_DISCLAIMER).toContain("Kết quả quá khứ không đảm bảo kết quả tương lai");
    expect(BACKTEST_DISCLAIMER).toContain("trượt giá");
    expect(BACKTEST_DISCLAIMER).toContain("giá điều chỉnh");
  });
});

describe("backtestUniverseSchema", () => {
  it("accepts symbol, watchlist, and screen discriminated variants", () => {
    expect(backtestUniverseSchema.parse({ kind: "symbol", symbol: " vnm " })).toEqual({
      kind: "symbol",
      symbol: "VNM",
    });
    expect(
      backtestUniverseSchema.parse({ kind: "watchlist", watchlistId: SAMPLE_UUID }),
    ).toEqual({ kind: "watchlist", watchlistId: SAMPLE_UUID });
    expect(backtestUniverseSchema.parse({ kind: "screen", screenId: SAMPLE_UUID })).toEqual({
      kind: "screen",
      screenId: SAMPLE_UUID,
    });
  });

  it("rejects unknown universe kinds or non-UUID watchlist/screen IDs", () => {
    expect(backtestUniverseSchema.safeParse({ kind: "exchange", code: "HOSE" }).success).toBe(
      false,
    );
    expect(
      backtestUniverseSchema.safeParse({ kind: "watchlist", watchlistId: "not-a-uuid" }).success,
    ).toBe(false);
    expect(backtestUniverseSchema.safeParse({ kind: "symbol", symbol: "" }).success).toBe(false);
  });
});

describe("backtestSpecSchema defaults and valid bounds", () => {
  it("accepts a valid spec and applies documented defaults", () => {
    const parsed = backtestSpecSchema.parse(VALID_SPEC);
    expect(parsed.universe).toEqual({ kind: "symbol", symbol: "FPT" });
    expect(parsed.timeframe).toBe("1D");
    expect(parsed.exit).toEqual([]);
    expect(parsed.positionPctNav).toBe(DEFAULT_POSITION_PCT_NAV);
    expect(parsed.maxPositions).toBe(DEFAULT_MAX_POSITIONS);
    expect(parsed.initialCash).toBe(DEFAULT_INITIAL_CASH);
    expect(parsed.benchmark).toBe("VNINDEX");
  });

  it("accepts exact 10-year range and up to 3 entry and 3 exit clauses", () => {
    const result = backtestSpecSchema.safeParse({
      ...VALID_SPEC,
      from: "2016-01-01",
      to: "2026-01-01",
      entry: [PRICE_ABOVE_SMA_CLAUSE, RSI_BELOW_30_CLAUSE, VOLUME_ABOVE_MA_CLAUSE],
      exit: [PRICE_ABOVE_SMA_CLAUSE, RSI_BELOW_30_CLAUSE, CHANGE_PCT_POSITIVE_CLAUSE],
      takeProfitPct: 0.25,
      stopLossPct: 0.08,
      maxHoldDays: 30,
    });
    expect(result.success).toBe(true);
  });
});

describe("backtestSpecSchema validation errors", () => {
  it("rejects 0 or 4 entry clauses and 4 exit clauses", () => {
    expect(backtestSpecSchema.safeParse({ ...VALID_SPEC, entry: [] }).success).toBe(false);
    expect(backtestSpecSchema.safeParse({ ...VALID_SPEC, entry: FOUR_CLAUSES }).success).toBe(
      false,
    );
    expect(backtestSpecSchema.safeParse({ ...VALID_SPEC, exit: FOUR_CLAUSES }).success).toBe(false);
  });

  it("rejects ranges longer than 10 years and inverted/equal date ranges", () => {
    expect(
      backtestSpecSchema.safeParse({ ...VALID_SPEC, from: "2015-01-01", to: "2026-01-01" }).success,
    ).toBe(false);
    expect(
      backtestSpecSchema.safeParse({ ...VALID_SPEC, from: "2016-01-01", to: "2026-01-02" }).success,
    ).toBe(false);
    expect(
      backtestSpecSchema.safeParse({ ...VALID_SPEC, from: "2025-01-01", to: "2025-01-01" }).success,
    ).toBe(false);
    expect(
      backtestSpecSchema.safeParse({ ...VALID_SPEC, from: "2025-06-01", to: "2025-01-01" }).success,
    ).toBe(false);
  });

  it("rejects 1m timeframe on spec or on any entry/exit operand", () => {
    expect(backtestSpecSchema.safeParse({ ...VALID_SPEC, timeframe: "1m" }).success).toBe(false);
    expect(
      backtestSpecSchema.safeParse({
        ...VALID_SPEC,
        entry: [
          { left: { kind: "price", timeframe: "1m" }, op: ">", right: { kind: "const", value: 50 } },
        ],
      }).success,
    ).toBe(false);
    expect(
      backtestSpecSchema.safeParse({
        ...VALID_SPEC,
        exit: [
          {
            left: { kind: "indicator", params: { id: "rsi", n: 14 }, timeframe: "1m" },
            op: ">",
            right: { kind: "const", value: 70 },
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("backtest response schemas", () => {
  it("validates metrics, result, and create response payloads", () => {
    expect(backtestMetricsSchema.parse(SAMPLE_METRICS)).toEqual(SAMPLE_METRICS);
    expect(backtestResultSchema.parse(SAMPLE_RESULT)).toEqual(SAMPLE_RESULT);
    expect(
      backtestCreateResponseSchema.parse({
        id: SAMPLE_UUID,
        status: "queued",
        resolvedSymbolsCount: 1,
        warnings: [],
        createdAt: SAMPLE_CREATED_AT,
      }).status,
    ).toBe("queued");
  });

  it("validates run summary and run detail payloads", () => {
    const parsedSpec = backtestSpecSchema.parse(VALID_SPEC);
    expect(
      backtestRunSummarySchema.parse({
        id: SAMPLE_UUID,
        status: "done",
        spec: parsedSpec,
        resolvedSymbolsCount: 1,
        warnings: [],
        createdAt: SAMPLE_CREATED_AT,
        startedAt: SAMPLE_CREATED_AT,
        finishedAt: SAMPLE_CREATED_AT,
        error: null,
        metrics: SAMPLE_METRICS,
      }).metrics?.tradeCount,
    ).toBe(SAMPLE_TRADE_COUNT);

    expect(
      backtestRunDetailSchema.parse({
        id: SAMPLE_UUID,
        status: "done",
        spec: parsedSpec,
        resolvedSymbols: ["FPT"],
        warnings: [],
        createdAt: SAMPLE_CREATED_AT,
        startedAt: SAMPLE_CREATED_AT,
        finishedAt: SAMPLE_CREATED_AT,
        error: null,
        result: SAMPLE_RESULT,
        disclaimer: BACKTEST_DISCLAIMER,
      }).result?.trades,
    ).toHaveLength(1);
  });
});
