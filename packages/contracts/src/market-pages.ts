import { z } from "zod";

import { currencySchema, freshnessClassSchema, marketSchema } from "./markets.js";

export const PERIOD_KEYS = ["1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "5Y", "ALL"] as const;
export const periodKeySchema = z.enum(PERIOD_KEYS);

/** Percent change per period; null when the stored history is shorter than the period (BR-204). */
export const periodReturnsSchema = z
  .record(periodKeySchema, z.number().nullable())
  .meta({ title: "PeriodReturns" });

/** One basket symbol. Prices are in the market's price units, traded value in wallet minor units. */
export const marketPageRowSchema = z
  .object({
    symbol: z.string(),
    name: z.string().nullable(),
    sector: z.string().nullable(),
    price: z.int().nullable(),
    previousClose: z.int().nullable(),
    change: z.int().nullable(),
    changePct: z.number().nullable(),
    volume: z.int().nullable(),
    tradedValueMinor: z.int().nullable(),
    priceScale: z.int(),
    freshness: freshnessClassSchema.nullable(),
    limit: z.enum(["up", "down"]).nullable(),
  })
  .meta({ title: "MarketPageRow" });

export const marketOverviewResponseSchema = z
  .object({
    market: marketSchema,
    sessionDate: z.iso.date().nullable(),
    inSession: z.boolean(),
    degraded: z.boolean(),
    index: z
      .object({
        symbol: z.string(),
        close: z.int().nullable(),
        priceScale: z.int(),
        returns: periodReturnsSchema,
      })
      .nullable(),
    breadth: z.object({
      up: z.int(),
      down: z.int(),
      unchanged: z.int(),
      limitUp: z.int().nullable(),
      limitDown: z.int().nullable(),
    }),
    movers: z.object({
      gainers: z.array(marketPageRowSchema),
      losers: z.array(marketPageRowSchema),
      value: z.array(marketPageRowSchema),
    }),
    heatmap: z.array(
      z.object({ sector: z.string(), tradedValueMinor: z.int(), rows: z.array(marketPageRowSchema) }),
    ),
  })
  .meta({ title: "MarketOverviewResponse" });

export const MARKET_BOARD_SORTS = ["symbol", "changePct", "volume", "tradedValue"] as const;
export const MARKET_BOARD_PAGE_SIZE = 50;
const SECTOR_MAX_LENGTH = 100;

export const marketBoardQuerySchema = z.object({
  sector: z.string().min(1).max(SECTOR_MAX_LENGTH).optional(),
  sort: z.enum(MARKET_BOARD_SORTS).default("symbol"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
});

export const marketBoardResponseSchema = z
  .object({
    market: marketSchema,
    page: z.int(),
    pageCount: z.int(),
    total: z.int(),
    sectors: z.array(z.string()),
    rows: z.array(marketPageRowSchema),
  })
  .meta({ title: "MarketBoardResponse" });

export const symbolOverviewResponseSchema = z
  .object({
    symbol: z.string(),
    market: marketSchema,
    exchange: z.string(),
    sector: z.string().nullable(),
    currency: currencySchema,
    priceScale: z.int(),
    sessionDate: z.iso.date().nullable(),
    inSession: z.boolean(),
    /** Hours of the current or next trading session; null for VN or without calendar rows. */
    sessionHours: z
      .object({
        date: z.iso.date(),
        opensAt: z.iso.datetime(),
        closesAt: z.iso.datetime(),
        breakStartsAt: z.iso.datetime().nullable(),
        breakEndsAt: z.iso.datetime().nullable(),
      })
      .nullable(),
    returns: periodReturnsSchema,
    stats: z.object({
      high52w: z.int().nullable(),
      low52w: z.int().nullable(),
      dayHigh: z.int().nullable(),
      dayLow: z.int().nullable(),
      open: z.int().nullable(),
      previousClose: z.int().nullable(),
      volume: z.int().nullable(),
      avgVolume20: z.int().nullable(),
      avgTradedValue20Minor: z.int().nullable(),
      dividendYieldTtmPct: z.number().nullable(),
      lastSplit: z
        .object({ exDate: z.iso.date(), numerator: z.int(), denominator: z.int() })
        .nullable(),
      beta1y: z.number().nullable(),
    }),
    corporateActions: z.array(
      z.object({
        kind: z.string(),
        exDate: z.iso.date(),
        paymentDate: z.iso.date().nullable(),
        cashPerShare: z.int().nullable(),
        cashPerShareScale: z.int(),
        ratioNumerator: z.int().nullable(),
        ratioDenominator: z.int().nullable(),
      }),
    ),
    peers: z.array(marketPageRowSchema),
  })
  .meta({ title: "SymbolOverviewResponse" });

export type PeriodKey = z.infer<typeof periodKeySchema>;
export type PeriodReturns = z.infer<typeof periodReturnsSchema>;
export type MarketPageRow = z.infer<typeof marketPageRowSchema>;
export type MarketOverviewResponse = z.infer<typeof marketOverviewResponseSchema>;
export type MarketBoardQuery = z.infer<typeof marketBoardQuerySchema>;
export type MarketBoardResponse = z.infer<typeof marketBoardResponseSchema>;
export type SymbolOverviewResponse = z.infer<typeof symbolOverviewResponseSchema>;
