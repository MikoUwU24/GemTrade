import { z } from "zod";

import { SYMBOL_MAX_LENGTH } from "./markets.js";

export const FOREIGN_LATEST_MAX_SYMBOLS = 100;
export const TIME_SALES_MAX_ROWS = 500;
const symbol = z.string().min(1).max(SYMBOL_MAX_LENGTH);
const unsigned = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const foreignFlowSchema = z.object({
  symbol,
  ts: unsigned,
  buyVolume: unsigned,
  buyValue: unsigned,
  sellVolume: unsigned,
  sellValue: unsigned,
  netVolume: z.int(),
  netValue: z.int(),
  roomRemaining: unsigned.nullable(),
}).meta({ title: "ForeignFlow" });

export const foreignDailySchema = foreignFlowSchema.omit({ ts: true }).extend({
  date: z.iso.date(),
}).meta({ title: "ForeignDaily" });

export const foreignLatestResponseSchema = z.object({ items: z.array(foreignFlowSchema) });
export const foreignHistoryResponseSchema = z.object({
  symbol,
  intraday: foreignFlowSchema.nullable(),
  days: z.array(foreignDailySchema),
});
export const foreignTopResponseSchema = z.object({
  asOf: z.iso.date().nullable(),
  source: z.enum(["intraday", "daily"]),
  buy: z.array(foreignFlowSchema),
  sell: z.array(foreignFlowSchema),
});

export const timeSalesRowSchema = z.object({
  ts: unsigned,
  price: z.int().positive(),
  volume: z.int().positive(),
  side: z.enum(["B", "S", "U"]),
}).meta({ title: "TimeSalesRow" });

export const timeSalesResponseSchema = z.object({
  symbol,
  session: z.enum(["current", "previous"]),
  date: z.iso.date(),
  rows: z.array(timeSalesRowSchema).max(TIME_SALES_MAX_ROWS),
});

export type ForeignFlow = z.infer<typeof foreignFlowSchema>;
export type ForeignDaily = z.infer<typeof foreignDailySchema>;
export type ForeignTopResponse = z.infer<typeof foreignTopResponseSchema>;
export type TimeSalesRow = z.infer<typeof timeSalesRowSchema>;
