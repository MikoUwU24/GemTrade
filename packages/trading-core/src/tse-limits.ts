import type { IntlRuleParams, PriceLimitTable, TickTable } from "@gemtrade/contracts";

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

function roundDownToTick(price: number, table: TickTable): number {
  return price - (price % tickSizeAt(price, table));
}

function roundUpToTick(price: number, table: TickTable): number {
  const tick = tickSizeAt(price, table);
  const remainder = price % tick;
  return remainder === 0 ? price : price + tick - remainder;
}

/**
 * TSE ceiling/floor from the previous close (D9). ref ± limit can fall between ticks (2 834 ¥ + 500 ¥
 * = 3 334 ¥ on a 5 ¥ tick), and an order must be on a tick, so the ceiling rounds down and the floor
 * up to the nearest tradable price; then a buy "at the ceiling" is a price a user can actually enter
 * (BR-186). The floor never drops below one tick, so a low-priced stock keeps a positive price.
 */
export function tsePriceBand(ref: number, rules: Pick<IntlRuleParams, "priceLimits" | "tickSizes">): PriceBand {
  if (rules.priceLimits === null) {
    throw new Error("tsePriceBand needs a price-limit table; the market rule set has none");
  }
  const limit = priceLimitAt(ref, rules.priceLimits);
  const minimumTick = tickSizeAt(0, rules.tickSizes);
  return {
    ceiling: roundDownToTick(ref + limit, rules.tickSizes),
    floor: roundUpToTick(Math.max(ref - limit, minimumTick), rules.tickSizes),
  };
}
