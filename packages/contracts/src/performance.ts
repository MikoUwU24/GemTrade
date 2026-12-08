import { z } from "zod";

// ⚠ cấu hình được sau
export const RISK_FREE_RATE_ANNUAL = 0.05;

export const PERFORMANCE_RANGES = ["1w", "1m", "3m", "6m", "ytd", "1y", "all"] as const;
export const performanceRangeSchema = z.enum(PERFORMANCE_RANGES);

export const BENCHMARK_SYMBOLS = ["VNINDEX", "VN30", "HNXINDEX"] as const;
export const benchmarkSymbolSchema = z.enum(BENCHMARK_SYMBOLS).meta({ title: "BenchmarkSymbol" });

export const PERFORMANCE_ACCOUNTS = ["base", "derivatives", "combined"] as const;
export const performanceAccountSchema = z.enum(PERFORMANCE_ACCOUNTS);

export const performanceQuerySchema = z.object({
  account: performanceAccountSchema.default("base"),
  accountId: z.uuid().optional(),
  range: performanceRangeSchema.default("1m"),
  benchmark: benchmarkSymbolSchema.default("VNINDEX"),
});

export const performanceMetricsSchema = z.object({
  twr: z.number().finite().nullable(),
  maxDrawdown: z.number().finite().nullable(),
  volatility: z.number().finite().nullable(),
  sharpe: z.number().finite().nullable(),
  beta: z.number().finite().nullable(),
  alpha: z.number().finite().nullable(),
});

export const performanceSeriesPointSchema = z.object({
  date: z.iso.date(),
  portfolio: z.number().finite(),
  benchmark: z.number().finite().nullable(),
});

export const performanceResultSchema = z.object({
  currency: z.string(),
  range: performanceRangeSchema,
  from: z.iso.date().nullable(),
  to: z.iso.date().nullable(),
  series: z.array(performanceSeriesPointSchema),
  metrics: performanceMetricsSchema,
});

export type PerformanceRange = z.infer<typeof performanceRangeSchema>;
export type BenchmarkSymbol = z.infer<typeof benchmarkSymbolSchema>;
export type PerformanceAccount = z.infer<typeof performanceAccountSchema>;
export type PerformanceQuery = z.infer<typeof performanceQuerySchema>;
export type PerformanceMetrics = z.infer<typeof performanceMetricsSchema>;
export type PerformanceSeriesPoint = z.infer<typeof performanceSeriesPointSchema>;
export type PerformanceResult = z.infer<typeof performanceResultSchema>;
