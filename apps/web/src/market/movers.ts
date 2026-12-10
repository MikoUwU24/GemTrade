import { TOP_MOVER_MIN_VALUE_VND, type Quote } from "@gemtrade/contracts";
import { tradedValue } from "./format-quote";

export type MoverKind = "gainers" | "losers" | "value";

const COMPARATORS: Record<MoverKind, (first: Quote, second: Quote) => number> = {
  gainers: (first, second) => second.chgPct - first.chgPct,
  losers: (first, second) => first.chgPct - second.chgPct,
  value: (first, second) => tradedValue(second) - tradedValue(first),
};

export function topMovers(quotes: readonly Quote[], kind: MoverKind, count: number): readonly Quote[] {
  return quotes
    .filter((quote) => quote.px > 0 && quote.vol > 0)
    .sort(COMPARATORS[kind])
    .slice(0, count);
}

const DECIMAL_BASE = 10;

/** BR-121: top lists count only symbols traded for at least 1 tỷ đ in the session. */
export function liquidQuotes(quotes: readonly Quote[], priceScaleOf: (symbol: string) => number): readonly Quote[] {
  return quotes.filter((quote) => tradedValue(quote) / DECIMAL_BASE ** priceScaleOf(quote.sym) >= TOP_MOVER_MIN_VALUE_VND);
}
