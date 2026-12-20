import type { Quote } from "@gemtrade/contracts";
import { createScaledPriceFormatter } from "../lib/format-number";

const PERCENT_FORMAT = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COMPACT_FORMAT = new Intl.NumberFormat("vi-VN", { notation: "compact", maximumFractionDigits: 1 });
const MISSING = "—";

function withSign(value: number, text: string): string {
  return value > 0 ? `+${text}` : text;
}

/** "+1,23%": two decimals with an explicit plus sign. */
export function formatSignedPercent(value: number): string {
  return `${withSign(value, PERCENT_FORMAT.format(value))}%`;
}

export function formatCompact(value: number): string {
  return COMPACT_FORMAT.format(value);
}

export interface QuoteTexts {
  readonly price: string;
  readonly change: string;
  readonly changePercent: string;
}

export function quoteTexts(quote: Quote | undefined, priceScale: number): QuoteTexts {
  if (!quote || quote.px <= 0) return { price: MISSING, change: MISSING, changePercent: MISSING };
  const format = createScaledPriceFormatter(priceScale);
  return {
    price: format(quote.px),
    change: withSign(quote.chg, format(quote.chg)),
    changePercent: formatSignedPercent(quote.chgPct),
  };
}

/** Approximate traded value in VND: the feed carries volume only, so this uses the last price. */
export function tradedValue(quote: Quote): number {
  return quote.px * quote.vol;
}
