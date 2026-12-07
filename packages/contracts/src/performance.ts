import { z } from "zod";

// ⚠ cấu hình được sau
export const RISK_FREE_RATE_ANNUAL = 0.05;

export const performanceMetricsSchema = z.object({
  twr: z.number().finite().nullable(),
  maxDrawdown: z.number().finite().nullable(),
  volatility: z.number().finite().nullable(),
  sharpe: z.number().finite().nullable(),
  beta: z.number().finite().nullable(),
  alpha: z.number().finite().nullable(),
});

export type PerformanceMetrics = z.infer<typeof performanceMetricsSchema>;
