import type { Quote } from "@gemtrade/contracts";
import { priceColor, type PriceColor } from "./price-color";

export type SortKey = "symbol" | "price" | "change" | "percent" | "volume";

export interface BoardSort {
  readonly key: SortKey;
  readonly direction: "asc" | "desc";
}

const COMPARATORS: Record<SortKey, (first: Quote, second: Quote) => number> = {
  symbol: (first, second) => first.sym.localeCompare(second.sym),
  price: (first, second) => first.px - second.px,
  change: (first, second) => first.chg - second.chg,
  percent: (first, second) => first.chgPct - second.chgPct,
  volume: (first, second) => first.vol - second.vol,
};

/** Cycles a column: largest first, smallest first, then back to the server's order. */
export function nextSort(current: BoardSort | null, key: SortKey): BoardSort | null {
  const firstDirection = key === "symbol" ? "asc" : "desc";
  if (current?.key !== key) return { key, direction: firstDirection };
  if (current.direction === firstDirection) return { key, direction: firstDirection === "asc" ? "desc" : "asc" };
  return null;
}

export function arrangeSymbols(
  quotes: readonly Quote[],
  sort: BoardSort | null,
  state: PriceColor | null,
): readonly string[] {
  const kept = state === null ? [...quotes] : quotes.filter((quote) => priceColor(quote.px, quote) === state);
  if (sort !== null) {
    const compare = COMPARATORS[sort.key];
    const factor = sort.direction === "asc" ? 1 : -1;
    kept.sort((first, second) => factor * compare(first, second));
  }
  return kept.map((quote) => quote.sym);
}
