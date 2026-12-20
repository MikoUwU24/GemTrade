import { z } from "zod";

export const MARKETS = ["vn", "us", "xetra", "lse", "paris", "tse"] as const;
export const CURRENCIES = ["VND", "USD", "EUR", "GBP", "JPY"] as const;
export const WALLET_CURRENCIES = ["USD", "EUR", "GBP", "JPY"] as const;
export const FRESHNESS_CLASSES = ["realtime", "delayed", "lost"] as const;
export const MARKET_STATUSES = ["open", "closed", "degraded"] as const;

export const marketSchema = z.enum(MARKETS).meta({ title: "Market" });
export const internationalMarketSchema = z.enum(MARKETS).exclude(["vn"]);
export const currencySchema = z.enum(CURRENCIES).meta({ title: "Currency" });
export const walletCurrencySchema = z.enum(WALLET_CURRENCIES).meta({ title: "WalletCurrency" });
export const freshnessClassSchema = z.enum(FRESHNESS_CLASSES).meta({ title: "FreshnessClass" });
export const marketStatusValueSchema = z.enum(MARKET_STATUSES).meta({ title: "MarketStatusValue" });

export type Market = z.infer<typeof marketSchema>;
export type Currency = z.infer<typeof currencySchema>;
export type WalletCurrency = z.infer<typeof walletCurrencySchema>;
export type FreshnessClass = z.infer<typeof freshnessClassSchema>;
export type MarketStatusValue = z.infer<typeof marketStatusValueSchema>;

export type InternationalMarket = Exclude<Market, "vn">;

export interface InternationalMarketInfo {
  readonly currency: WalletCurrency;
  readonly timeZone: string;
  /** Symbol suffix after the last dot: "US" | "DE" | "L" | "PA" | "T". */
  readonly suffix: string;
  /** instruments.exchange values (also orders.market). */
  readonly exchanges: readonly string[];
  /** exchange_calendars code. */
  readonly calendarCode: string;
  /** instrument_groups code. */
  readonly universeGroup: string;
  /** Symbol of the daily index bars. */
  readonly benchmarkSymbol: string;
  /** Default price_scale of the market's stocks. */
  readonly priceScale: number;
  /** Price units per currency minor unit (D3). */
  readonly priceDivisor: number;
  readonly newsRegion: "us" | "eu" | "jp";
  /** Web attribution text. */
  readonly sourceLabel: string;
  /** Vietnamese name used in notifications and banners, e.g. "Nhật (TSE)". */
  readonly displayName: string;
}

const YAHOO_SOURCE_LABEL = "Dữ liệu: Yahoo Finance";
const CENT_PRICE_SCALE = 2;
const YEN_PRICE_SCALE = 1;
const UNIT_DIVISOR = 1;
const SUBUNITS_PER_PENNY_DIVISOR = 100;
const YEN_TENTHS_DIVISOR = 10;

/** Registry of every non-VN market (BR-170, BR-172, D1, D3). */
export const INTERNATIONAL_MARKETS: Readonly<Record<InternationalMarket, InternationalMarketInfo>> = {
  us: {
    currency: "USD",
    timeZone: "America/New_York",
    suffix: "US",
    exchanges: ["NYSE", "NASDAQ"],
    calendarCode: "XNYS",
    universeGroup: "US_UNIVERSE",
    benchmarkSymbol: "GSPC.US",
    priceScale: CENT_PRICE_SCALE,
    priceDivisor: UNIT_DIVISOR,
    newsRegion: "us",
    sourceLabel: "Dữ liệu: Alpaca (IEX/SIP), Yahoo Finance",
    displayName: "Mỹ",
  },
  xetra: {
    currency: "EUR",
    timeZone: "Europe/Berlin",
    suffix: "DE",
    exchanges: ["XETRA"],
    calendarCode: "XETR",
    universeGroup: "XETRA_UNIVERSE",
    benchmarkSymbol: "GDAXI.DE",
    priceScale: CENT_PRICE_SCALE,
    priceDivisor: UNIT_DIVISOR,
    newsRegion: "eu",
    sourceLabel: YAHOO_SOURCE_LABEL,
    displayName: "Đức (XETRA)",
  },
  lse: {
    currency: "GBP",
    timeZone: "Europe/London",
    suffix: "L",
    exchanges: ["LSE"],
    calendarCode: "XLON",
    universeGroup: "LSE_UNIVERSE",
    benchmarkSymbol: "FTSE.L",
    priceScale: CENT_PRICE_SCALE,
    priceDivisor: SUBUNITS_PER_PENNY_DIVISOR,
    newsRegion: "eu",
    sourceLabel: YAHOO_SOURCE_LABEL,
    displayName: "Anh (LSE)",
  },
  paris: {
    currency: "EUR",
    timeZone: "Europe/Paris",
    suffix: "PA",
    exchanges: ["EPA"],
    calendarCode: "XPAR",
    universeGroup: "PARIS_UNIVERSE",
    benchmarkSymbol: "FCHI.PA",
    priceScale: CENT_PRICE_SCALE,
    priceDivisor: UNIT_DIVISOR,
    newsRegion: "eu",
    sourceLabel: YAHOO_SOURCE_LABEL,
    displayName: "Pháp (Euronext Paris)",
  },
  tse: {
    currency: "JPY",
    timeZone: "Asia/Tokyo",
    suffix: "T",
    exchanges: ["TSE"],
    calendarCode: "XTKS",
    universeGroup: "TSE_UNIVERSE",
    benchmarkSymbol: "N225.T",
    priceScale: YEN_PRICE_SCALE,
    priceDivisor: YEN_TENTHS_DIVISOR,
    newsRegion: "jp",
    sourceLabel: YAHOO_SOURCE_LABEL,
    displayName: "Nhật (TSE)",
  },
};

export const INTERNATIONAL_MARKET_IDS: readonly InternationalMarket[] = MARKETS.filter(isInternationalMarket);

export function isInternationalMarket(market: Market): market is InternationalMarket {
  return market !== "vn";
}

export type MarketRegion = "vn" | InternationalMarketInfo["newsRegion"];

export interface MarketRegionInfo {
  readonly region: MarketRegion;
  readonly label: string;
  readonly markets: readonly Market[];
}

const REGION_LABEL: Readonly<Record<MarketRegion, string>> = { vn: "VN", us: "Mỹ", eu: "EU", jp: "Nhật" };
const REGION_ORDER: readonly MarketRegion[] = ["vn", "us", "eu", "jp"];

function marketsOfRegion(region: MarketRegion): readonly Market[] {
  if (region === "vn") return ["vn"];
  return INTERNATIONAL_MARKET_IDS.filter((market) => INTERNATIONAL_MARKETS[market].newsRegion === region);
}

/** Regions of the market selector in display order (BR-200). */
export const MARKET_REGIONS: readonly MarketRegionInfo[] = REGION_ORDER.map((region) => ({
  region,
  label: REGION_LABEL[region],
  markets: marketsOfRegion(region),
}));

/** Short market names of the selector and the symbol breadcrumb. */
export const MARKET_TAB_LABEL: Readonly<Record<Market, string>> = {
  vn: "VN",
  us: "Mỹ",
  xetra: "XETRA",
  lse: "LSE",
  paris: "Euronext Paris",
  tse: "TSE",
};

/** Web path of a market's overview page; regions with several exchanges add the exchange segment. */
export function marketPagePath(market: Market): string {
  if (!isInternationalMarket(market)) return "/market";
  const region = INTERNATIONAL_MARKETS[market].newsRegion;
  return marketsOfRegion(region).length > 1 ? `/market/${region}/${market}` : `/market/${region}`;
}

function fromRegistry<T>(pick: (info: InternationalMarketInfo) => T): Record<InternationalMarket, T> {
  return Object.fromEntries(
    INTERNATIONAL_MARKET_IDS.map((market) => [market, pick(INTERNATIONAL_MARKETS[market])]),
  ) as Record<InternationalMarket, T>;
}

export const MARKET_CURRENCY: Readonly<Record<Market, Currency>> = {
  vn: "VND",
  ...fromRegistry((info) => info.currency),
};

export const MARKET_TIME_ZONE: Readonly<Record<Market, string>> = {
  vn: "Asia/Ho_Chi_Minh",
  ...fromRegistry((info) => info.timeZone),
};

export const CURRENCY_MINOR_DIGITS: Readonly<Record<Currency, number>> = {
  VND: 0,
  USD: 2,
  EUR: 2,
  GBP: 2,
  JPY: 0,
};

export const MARKET_SUFFIX: Readonly<Record<InternationalMarket, string>> = fromRegistry((info) => info.suffix);

const EXCHANGE_TO_MARKET = new Map<string, InternationalMarket>(
  INTERNATIONAL_MARKET_IDS.flatMap((market) =>
    INTERNATIONAL_MARKETS[market].exchanges.map((exchange) => [exchange, market] as const),
  ),
);

/** Maps an instruments.exchange / orders.market value to its international market, or null (VN, INDEX, …). */
export function marketOfExchange(exchange: string): InternationalMarket | null {
  return EXCHANGE_TO_MARKET.get(exchange) ?? null;
}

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

export interface QuoteUnits {
  /** Currency the symbol trades in, so also the wallet its orders use. */
  readonly currency: WalletCurrency;
  /** Price units per currency minor unit (D3). */
  readonly priceDivisor: number;
}

/**
 * LSE lines that trade in another currency than pence. Their stored prices are cents, so both the
 * wallet and the divisor differ from the market's. Mirrored in `international/markets.py`.
 */
const QUOTE_CURRENCY_BY_SYMBOL: ReadonlyMap<string, WalletCurrency> = new Map([
  ["CPG.L", "USD"],
  ["IHG.L", "USD"],
  ["MTLN.L", "EUR"],
]);

/** Currency and price unit of an international symbol; money code reads this, never the market's defaults. */
export function quoteUnitsOf(symbol: string): QuoteUnits {
  const { market } = splitMarketSymbol(symbol);
  if (!isInternationalMarket(market)) {
    throw new RangeError(`${symbol} has no international market suffix; quote units exist only for non-VN symbols.`);
  }
  const currency = QUOTE_CURRENCY_BY_SYMBOL.get(symbol.toUpperCase());
  if (currency !== undefined) return { currency, priceDivisor: UNIT_DIVISOR };
  const info = INTERNATIONAL_MARKETS[market];
  return { currency: info.currency, priceDivisor: info.priceDivisor };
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
