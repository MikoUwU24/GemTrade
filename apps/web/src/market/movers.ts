import type { Quote } from "@gemtrade/contracts";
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
