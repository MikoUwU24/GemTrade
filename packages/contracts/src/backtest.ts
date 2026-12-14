import { z } from "zod";

import { clauseSchema } from "./alerts.js";
import { SYMBOL_MAX_LENGTH } from "./markets.js";
import { benchmarkSymbolSchema, performanceMetricsSchema } from "./performance.js";

export const BACKTEST_MAX_YEARS = 10;
export const BACKTEST_MAX_SYMBOLS = 100;
export const BACKTEST_DAILY_RUNS = 10;
export const BACKTEST_KEEP_RESULTS = 20;

export const BACKTEST_DISCLAIMER =
  "Kết quả quá khứ không đảm bảo kết quả tương lai; mô phỏng không tính trượt giá thực tế và thanh khoản. Dữ liệu sử dụng giá điều chỉnh (đã phản ánh cổ tức/chia tách), không cộng thêm cổ tức tiền mặt riêng.";

const BACKTEST_MAX_ENTRY_CLAUSES = 3;
const BACKTEST_MAX_EXIT_CLAUSES = 3;
const MAX_TAKE_PROFIT_PCT = 10;
const MAX_STOP_LOSS_PCT = 1;
const MAX_HOLD_DAYS = 2500;
const MAX_POSITION_PCT_NAV = 1;
const DEFAULT_POSITION_PCT_NAV = 0.1;
const DEFAULT_MAX_POSITIONS = 10;
const DEFAULT_INITIAL_CASH = 1_000_000_000;
const DATE_PARTS_COUNT = 3;

export const BACKTEST_STATUSES = ["queued", "running", "done", "failed"] as const;
export const BACKTEST_EXIT_REASONS = [
  "signal",
  "take_profit",
  "stop_loss",
  "max_hold",
  "end_of_period",
] as const;

export const backtestStatusSchema = z.enum(BACKTEST_STATUSES).meta({ title: "BacktestStatus" });
export const backtestExitReasonSchema = z
  .enum(BACKTEST_EXIT_REASONS)
  .meta({ title: "BacktestExitReason" });

export const backtestSymbolUniverseSchema = z
  .strictObject({
    kind: z.literal("symbol"),
    symbol: z.string().trim().min(1).max(SYMBOL_MAX_LENGTH).toUpperCase(),
  })
  .meta({ title: "BacktestSymbolUniverse" });

export const backtestWatchlistUniverseSchema = z
  .strictObject({
    kind: z.literal("watchlist"),
    watchlistId: z.uuid(),
  })
  .meta({ title: "BacktestWatchlistUniverse" });

export const backtestScreenUniverseSchema = z
  .strictObject({
    kind: z.literal("screen"),
    screenId: z.uuid(),
  })
  .meta({ title: "BacktestScreenUniverse" });

export const backtestUniverseSchema = z
  .discriminatedUnion("kind", [
    backtestSymbolUniverseSchema,
    backtestWatchlistUniverseSchema,
    backtestScreenUniverseSchema,
  ])
  .meta({ title: "BacktestUniverse" });

interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const parseIsoDate = (isoDate: string): CalendarDate | null => {
  const parts = isoDate.split("-");
  if (parts.length !== DATE_PARTS_COUNT) {
    return null;
  }
  const [yearPart, monthPart, dayPart] = parts;
  const year = Number(yearPart);
  const month = Number(monthPart);
  const day = Number(dayPart);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }
  return { year, month, day };
};

const addCalendarYearsUtcMs = (date: CalendarDate, years: number): number => {
  const targetYear = date.year + years;
  const daysInTargetMonth = new Date(Date.UTC(targetYear, date.month, 0)).getUTCDate();
  const clampedDay = Math.min(date.day, daysInTargetMonth);
  return Date.UTC(targetYear, date.month - 1, clampedDay);
};

export const backtestSpecSchema = z
  .object({
    universe: backtestUniverseSchema,
    from: z.iso.date(),
    to: z.iso.date(),
    timeframe: z.literal("1D").default("1D"),
    entry: z.array(clauseSchema).min(1).max(BACKTEST_MAX_ENTRY_CLAUSES),
    exit: z.array(clauseSchema).max(BACKTEST_MAX_EXIT_CLAUSES).default([]),
    takeProfitPct: z.number().positive().max(MAX_TAKE_PROFIT_PCT).optional(),
    stopLossPct: z.number().positive().max(MAX_STOP_LOSS_PCT).optional(),
    maxHoldDays: z.int().positive().max(MAX_HOLD_DAYS).optional(),
    positionPctNav: z.number().positive().max(MAX_POSITION_PCT_NAV).default(DEFAULT_POSITION_PCT_NAV),
    maxPositions: z.int().min(1).max(BACKTEST_MAX_SYMBOLS).default(DEFAULT_MAX_POSITIONS),
    initialCash: z.number().positive().default(DEFAULT_INITIAL_CASH),
    benchmark: benchmarkSymbolSchema.default("VNINDEX"),
  })
  .superRefine((spec, context) => {
    const fromDate = parseIsoDate(spec.from);
    const toDate = parseIsoDate(spec.to);
    if (fromDate === null || toDate === null) {
      return;
    }
    const fromMs = Date.UTC(fromDate.year, fromDate.month - 1, fromDate.day);
    const toMs = Date.UTC(toDate.year, toDate.month - 1, toDate.day);
    if (fromMs >= toMs) {
      context.addIssue({
        code: "custom",
        path: ["to"],
        message: "to must be later than from",
      });
      return;
    }
    const maxToMs = addCalendarYearsUtcMs(fromDate, BACKTEST_MAX_YEARS);
    if (toMs > maxToMs) {
      context.addIssue({
        code: "custom",
        path: ["to"],
        message: `Date range cannot exceed ${String(BACKTEST_MAX_YEARS)} years`,
      });
    }
  })
  .meta({ title: "BacktestSpec" });

export const backtestEquityPointSchema = z
  .object({
    date: z.iso.date(),
    equity: z.number().finite(),
    benchmark: z.number().finite().nullable(),
  })
  .meta({ title: "BacktestEquityPoint" });

export const backtestTradeSchema = z
  .object({
    symbol: z.string().min(1),
    entryDate: z.iso.date(),
    exitDate: z.iso.date(),
    entryPrice: z.number().finite().positive(),
    exitPrice: z.number().finite().positive(),
    quantity: z.int().positive(),
    pnl: z.number().finite(),
    pnlPct: z.number().finite(),
    fee: z.number().finite().nonnegative(),
    tax: z.number().finite().nonnegative(),
    exitReason: backtestExitReasonSchema,
  })
  .meta({ title: "BacktestTrade" });

export const backtestMetricsSchema = performanceMetricsSchema
  .extend({
    winRate: z.number().finite().min(0).max(1).nullable(),
    avgTradePnl: z.number().finite().nullable(),
    tradeCount: z.int().nonnegative(),
  })
  .meta({ title: "BacktestMetrics" });

export const backtestResultSchema = z
  .object({
    equity: z.array(backtestEquityPointSchema),
    trades: z.array(backtestTradeSchema),
    metrics: backtestMetricsSchema,
    disclaimer: z.string().default(BACKTEST_DISCLAIMER),
  })
  .meta({ title: "BacktestResult" });

export const backtestCreateResponseSchema = z.object({
  id: z.uuid(),
  status: backtestStatusSchema,
  resolvedSymbolsCount: z.int().nonnegative(),
  warnings: z.array(z.string()),
  createdAt: z.iso.datetime(),
});

export const backtestRunSummarySchema = z.object({
  id: z.uuid(),
  status: backtestStatusSchema,
  spec: backtestSpecSchema,
  resolvedSymbolsCount: z.int().nonnegative(),
  warnings: z.array(z.string()),
  createdAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  error: z.string().nullable(),
  metrics: backtestMetricsSchema.nullable(),
});

export const backtestRunDetailSchema = z.object({
  id: z.uuid(),
  status: backtestStatusSchema,
  spec: backtestSpecSchema,
  resolvedSymbols: z.array(z.string()),
  warnings: z.array(z.string()),
  createdAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  error: z.string().nullable(),
  result: backtestResultSchema.nullable(),
  disclaimer: z.string(),
});

export const backtestRunListSchema = z.object({
  items: z.array(backtestRunSummarySchema),
});

export type BacktestStatus = z.infer<typeof backtestStatusSchema>;
export type BacktestExitReason = z.infer<typeof backtestExitReasonSchema>;
export type BacktestUniverse = z.infer<typeof backtestUniverseSchema>;
export type BacktestSpec = z.infer<typeof backtestSpecSchema>;
export type BacktestEquityPoint = z.infer<typeof backtestEquityPointSchema>;
export type BacktestTrade = z.infer<typeof backtestTradeSchema>;
export type BacktestMetrics = z.infer<typeof backtestMetricsSchema>;
export type BacktestResult = z.infer<typeof backtestResultSchema>;
export type BacktestCreateResponse = z.infer<typeof backtestCreateResponseSchema>;
export type BacktestRunSummary = z.infer<typeof backtestRunSummarySchema>;
export type BacktestRunDetail = z.infer<typeof backtestRunDetailSchema>;
export type BacktestRunList = z.infer<typeof backtestRunListSchema>;
