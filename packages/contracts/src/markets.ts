import { z } from "zod";

export const MARKETS = ["vn", "us"] as const;
export const CURRENCIES = ["VND", "USD", "EUR", "GBP", "JPY"] as const;
export const WALLET_CURRENCIES = ["USD", "EUR", "GBP", "JPY"] as const;
export const FRESHNESS_CLASSES = ["realtime", "delayed", "lost"] as const;
export const MARKET_STATUSES = ["open", "closed", "degraded"] as const;

export const marketSchema = z.enum(MARKETS).meta({ title: "Market" });
export const currencySchema = z.enum(CURRENCIES).meta({ title: "Currency" });
export const walletCurrencySchema = z.enum(WALLET_CURRENCIES).meta({ title: "WalletCurrency" });
export const freshnessClassSchema = z.enum(FRESHNESS_CLASSES).meta({ title: "FreshnessClass" });
export const marketStatusValueSchema = z.enum(MARKET_STATUSES).meta({ title: "MarketStatusValue" });

export type Market = z.infer<typeof marketSchema>;
export type Currency = z.infer<typeof currencySchema>;
export type WalletCurrency = z.infer<typeof walletCurrencySchema>;
export type FreshnessClass = z.infer<typeof freshnessClassSchema>;
export type MarketStatusValue = z.infer<typeof marketStatusValueSchema>;

export const MARKET_CURRENCY: Readonly<Record<Market, Currency>> = {
  vn: "VND",
  us: "USD",
};

export const MARKET_TIME_ZONE: Readonly<Record<Market, string>> = {
  vn: "Asia/Ho_Chi_Minh",
  us: "America/New_York",
};

export const CURRENCY_MINOR_DIGITS: Readonly<Record<Currency, number>> = {
  VND: 0,
  USD: 2,
  EUR: 2,
  GBP: 2,
  JPY: 0,
};

export const MARKET_SUFFIX: Readonly<Record<Exclude<Market, "vn">, string>> = {
  us: "US",
};

export const SYMBOL_MAX_LENGTH = 24;
export const marketSymbolSchema = z.string().max(SYMBOL_MAX_LENGTH).regex(/^[A-Z0-9]+(?:[.-][A-Z0-9]+)*$/);

const SUFFIX_TO_MARKET = new Map<string, Market>(
  Object.entries(MARKET_SUFFIX).map(([market, suffix]) => [suffix, market as Market]),
);

export interface MarketSymbolParts {
  readonly root: string;
  readonly market: Market;
}

/** Splits a symbol on its last dot only when the suffix names a known non-VN market (BR-170). */
export function splitMarketSymbol(symbol: string): MarketSymbolParts {
  const dotIndex = symbol.lastIndexOf(".");
  if (dotIndex <= 0) {
    return { root: symbol, market: "vn" };
  }
  const suffix = symbol.slice(dotIndex + 1).toUpperCase();
  const market = SUFFIX_TO_MARKET.get(suffix);
  if (market === undefined) {
    return { root: symbol, market: "vn" };
  }
  return { root: symbol.slice(0, dotIndex), market };
}

export const freshnessSchema = z
  .object({
    class: freshnessClassSchema,
    asOf: z.iso.datetime(),
  })
  .meta({ title: "Freshness" });

export const marketStatusSchema = z
  .object({
    market: marketSchema,
    status: marketStatusValueSchema,
  })
  .meta({ title: "MarketStatus" });

export type Freshness = z.infer<typeof freshnessSchema>;
export type MarketStatus = z.infer<typeof marketStatusSchema>;
