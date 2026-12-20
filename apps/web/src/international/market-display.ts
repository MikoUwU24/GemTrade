import {
  CURRENCY_MINOR_DIGITS,
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  isInternationalMarket,
  type Market,
  quoteUnitsOf,
  splitMarketSymbol,
} from "@gemtrade/contracts";
import { formatMoney } from "../format/money";
import { createScaledPriceFormatter } from "../lib/format-number";

/**
 * Markets whose quote unit is not the wallet's minor unit get a suffix instead of a currency sign:
 * LSE quotes pence (GBX) and TSE quotes tenths of a yen (D3).
 */
const QUOTE_UNIT_SUFFIX: Readonly<Partial<Record<InternationalMarket, string>>> = {
  lse: "GBX",
  tse: "¥",
};

const ZONE_LABEL: Readonly<Partial<Record<InternationalMarket, string>>> = { us: "ET" };
const EXCHANGE_TIME_LABEL = "giờ sàn";

/** International market of a symbol suffix (`SAP.DE` gives xetra); VN symbols give undefined. */
export function internationalMarketOf(symbol: string): InternationalMarket | undefined {
  const { market } = splitMarketSymbol(symbol);
  return isInternationalMarket(market) ? market : undefined;
}

/** Short time-zone label next to a delayed price: ET for New York, "giờ sàn" elsewhere abroad. */
export function marketZoneLabel(market: Market): string {
  if (!isInternationalMarket(market)) return "VN";
  return ZONE_LABEL[market] ?? EXCHANGE_TIME_LABEL;
}

/**
 * Formats a stored price in the quote notation of its symbol: the market's, or the currency's own for
 * an LSE line that trades in USD or EUR.
 */
export function createSymbolPriceFormatter(symbol: string): (price: number) => string {
  const market = internationalMarketOf(symbol) ?? "us";
  const { currency } = quoteUnitsOf(symbol);
  if (currency !== INTERNATIONAL_MARKETS[market].currency) return (price) => formatMoney(price, currency);
  return createInternationalPriceFormatter(market);
}

/** Formats a stored price (integer at the market's price scale) in the market's quote notation. */
export function createInternationalPriceFormatter(market: InternationalMarket): (price: number) => string {
  const info = INTERNATIONAL_MARKETS[market];
  const suffix = QUOTE_UNIT_SUFFIX[market];
  if (suffix === undefined && info.priceScale === CURRENCY_MINOR_DIGITS[info.currency]) {
    return (price) => formatMoney(price, info.currency);
  }
  const format = createScaledPriceFormatter(info.priceScale);
  return (price) => `${format(price)} ${suffix ?? info.currency}`;
}

/** Chart legend caption naming the exchange's clock, e.g. "Giờ London (LSE)". */
export function marketClockCaption(market: InternationalMarket): string {
  return MARKET_CLOCK_CAPTION[market];
}

const MARKET_CLOCK_CAPTION: Readonly<Record<InternationalMarket, string>> = {
  us: "Giờ New York (ET)",
  xetra: "Giờ Frankfurt (XETRA)",
  lse: "Giờ London (LSE)",
  paris: "Giờ Paris (Euronext)",
  tse: "Giờ Tokyo (TSE)",
};
