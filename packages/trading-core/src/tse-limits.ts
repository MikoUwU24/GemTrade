import type { IntlRuleParams, PriceLimitTable } from "@gemtrade/contracts";

import { tickSizeAt } from "./tick-size.js";

/** TSE daily price limit for a reference price (D9): the first row whose `belowRef` exceeds `ref`. */
export function priceLimitAt(ref: number, table: PriceLimitTable): number {
  const row = table.find((entry) => entry.belowRef === null || ref < entry.belowRef);
  if (row === undefined) {
    throw new RangeError(`price-limit table has no open-ended row for reference ${String(ref)}`);
  }
  return row.limit;
}

export interface PriceBand {
  readonly ceiling: number;
  readonly floor: number;
}

/**
 * TSE ceiling/floor from the previous close (D9). The floor never drops below one tick, so a
 * low-priced stock can still be bought at a positive price.
 */
export function tsePriceBand(ref: number, rules: Pick<IntlRuleParams, "priceLimits" | "tickSizes">): PriceBand {
  if (rules.priceLimits === null) {
    throw new Error("tsePriceBand needs a price-limit table; the market rule set has none");
  }
  const limit = priceLimitAt(ref, rules.priceLimits);
  const minimumTick = tickSizeAt(0, rules.tickSizes);
  return { ceiling: ref + limit, floor: Math.max(ref - limit, minimumTick) };
}
