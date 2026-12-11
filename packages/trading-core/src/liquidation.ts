import type { FuturesRuleParams } from "@gemtrade/contracts";

import { type FuturesAccountState, marginSnapshot } from "./futures.js";
import { assessMarginRisk } from "./risk.js";

const SEARCH_CEILING_FACTOR = 10;
const HALF_DIVISOR = 2;

function isLiquidating(input: {
  readonly account: FuturesAccountState;
  readonly rules: FuturesRuleParams;
  readonly symbol: string;
  readonly price: number;
}): boolean {
  const { account, rules, symbol, price } = input;
  const moved = {
    ...account,
    positions: account.positions.map((position) => position.symbol === symbol ? { ...position, markPrice: price } : position),
  };
  const level = assessMarginRisk({ snapshot: marginSnapshot({ account: moved, rules }), rules });
  return level === "liquidate" || level === "insolvent";
}

/** Finds the first tick that would liquidate a futures position, holding other marks fixed. */
export function estimateLiquidationPrice(input: {
  readonly account: FuturesAccountState;
  readonly rules: FuturesRuleParams;
  readonly symbol: string;
  readonly tick: number;
}): number | null {
  const { account, rules, symbol, tick } = input;
  if (!Number.isSafeInteger(tick) || tick <= 0) throw new RangeError("tick must be a positive integer");
  const position = account.positions.find((candidate) => candidate.symbol === symbol && candidate.netQuantity !== 0);
  if (position === undefined) return null;
  const mark = position.markPrice ?? position.lastSettlePrice ?? position.avgPrice;
  if (isLiquidating({ account, rules, symbol, price: mark })) return null;

  const long = position.netQuantity > 0;
  let safe = Math.round(mark / tick);
  let bad = long ? 1 : Math.round((mark * SEARCH_CEILING_FACTOR) / tick);
  if (!isLiquidating({ account, rules, symbol, price: bad * tick })) return null;

  while (Math.abs(bad - safe) > 1) {
    const middle = Math.floor((bad + safe) / HALF_DIVISOR);
    if (isLiquidating({ account, rules, symbol, price: middle * tick })) bad = middle;
    else safe = middle;
  }
  return bad * tick;
}
