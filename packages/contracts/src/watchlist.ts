import { z } from "zod";

import { currencySchema, freshnessSchema, marketSchema, SYMBOL_MAX_LENGTH } from "./markets.js";

export const MAX_WATCHLISTS = 10;
export const MAX_WATCHLIST_SYMBOLS = 100;
const WATCHLIST_NAME_MAX_LENGTH = 50;

const symbolSchema = z.string().trim().min(1).max(SYMBOL_MAX_LENGTH).toUpperCase();

export const watchlistItemSchema = z.object({
  symbol: z.string(),
  position: z.int().nonnegative(),
  tradable: z.boolean(),
  freshness: freshnessSchema.optional(),
  market: marketSchema.optional(),
  currency: currencySchema.optional(),
  priceScale: z.int().nonnegative().optional(),
});

export const watchlistSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.int().positive(),
  items: z.array(watchlistItemSchema),
});

export const watchlistWriteSchema = z.object({
  name: z.string().trim().min(1).max(WATCHLIST_NAME_MAX_LENGTH),
  symbols: z
    .array(symbolSchema)
    .max(MAX_WATCHLIST_SYMBOLS)
    .refine((symbols) => new Set(symbols).size === symbols.length, {
      message: "Symbols must be unique",
    }),
});

export type WatchlistItem = z.infer<typeof watchlistItemSchema>;
export type Watchlist = z.infer<typeof watchlistSchema>;
export type WatchlistWrite = z.infer<typeof watchlistWriteSchema>;
