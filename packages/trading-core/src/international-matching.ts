import type { OrderSide } from "@gemtrade/contracts";

import { assertSafeInt, BPS_DENOMINATOR } from "./money.js";
import type { UsRules } from "./rule-set.js";
import { tickSizeAt } from "./tick-size.js";

const BPS_DENOMINATOR_BIGINT = BigInt(BPS_DENOMINATOR);
const ONE_BIGINT = 1n;

export type BarFeed = "iex" | "sip";

/** 1-minute IEX bars (realtime symbols) and 15-minute SIP bars (delayed symbols). */
export const US_BAR_DURATION_MS: Readonly<Record<BarFeed, number>> = { iex: 60_000, sip: 900_000 };

export interface MatchBar {
  readonly start: Date;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly volume: number;
  readonly feed: BarFeed;
}

export interface PendingUsOrder {
  readonly side: OrderSide;
  readonly type: "LO" | "MKT";
  readonly quantity: number;
  readonly filledQuantity: number;
  readonly limitPrice: number | null;
  readonly placedAt: Date;
  /** End of the last bar this order was matched against, from either stream (`orders.matched_through`). */
  readonly matchedThrough?: Date | null;
}

export interface InternationalFillDraft {
  readonly quantity: number;
  readonly price: number;
}

/** BR-182: only bars that start at or after the order time. */
export function isEligibleBar(placedAt: Date, bar: Pick<MatchBar, "start">): boolean {
  return bar.start.getTime() >= placedAt.getTime();
}

export function usBarEnd(bar: Pick<MatchBar, "start" | "feed">): Date {
  return new Date(bar.start.getTime() + US_BAR_DURATION_MS[bar.feed]);
}

/**
 * BR-182 plus the order's watermark: each moment of the session is matched at most once, from
 * whichever stream delivers it first, so a class switch between the 1m and 15m streams neither
 * counts a window twice nor drops it.
 */
export function isUnseenEligibleBar(
  order: Pick<PendingUsOrder, "placedAt" | "matchedThrough">,
  bar: Pick<MatchBar, "start">,
): boolean {
  if (!isEligibleBar(order.placedAt, bar)) return false;
  const matchedThrough = order.matchedThrough ?? null;
  return matchedThrough === null || bar.start.getTime() >= matchedThrough.getTime();
}

/** BR-185: per-bar cap, IEX volume scaled by the configured factor. */
export function barFillCap(bar: Pick<MatchBar, "volume" | "feed">, rules: UsRules): number {
  assertSafeInt(bar.volume, "barVolume");
  if (bar.volume <= 0) {
    return 0;
  }
  const factor = BigInt(bar.feed === "iex" ? rules.iexVolumeFactor : 1);
  const cap = (BigInt(bar.volume) * factor * BigInt(rules.maxBarVolumeBps)) / BPS_DENOMINATOR_BIGINT;
  return assertSafeInt(Number(cap), "barFillCap");
}

function ceilToTick(value: bigint, tick: bigint): bigint {
  return ((value + tick - ONE_BIGINT) / tick) * tick;
}

function floorToTick(value: bigint, tick: bigint): bigint {
  return (value / tick) * tick;
}

/** BR-184: open moved against the user, rounded to the tick against the user. */
export function marketFillPrice(side: OrderSide, open: number, rules: UsRules): number {
  assertSafeInt(open, "marketFillOpen");
  if (open <= 0) {
    throw new RangeError(`marketFillOpen must be positive (got ${String(open)})`);
  }
  if (side === "buy") {
    const numerator = BigInt(open) * BigInt(BPS_DENOMINATOR + rules.mktSlippageBps);
    const slipped = (numerator + BPS_DENOMINATOR_BIGINT - ONE_BIGINT) / BPS_DENOMINATOR_BIGINT;
    const tick = BigInt(tickSizeAt(assertSafeInt(Number(slipped), "marketFillSlippedBuy"), rules.tickSizes));
    return assertSafeInt(Number(ceilToTick(slipped, tick)), "marketFillBuyPrice");
  }
  const numerator = BigInt(open) * BigInt(BPS_DENOMINATOR - rules.mktSlippageBps);
  const slipped = numerator / BPS_DENOMINATOR_BIGINT;
  const tick = BigInt(tickSizeAt(assertSafeInt(Number(slipped), "marketFillSlippedSell"), rules.tickSizes));
  return assertSafeInt(Number(floorToTick(slipped, tick)), "marketFillSellPrice");
}

function capOrderQuantity(remaining: number, bar: MatchBar, rules: UsRules): number {
  const rawCap = barFillCap(bar, rules);
  const cappedByLot = Math.floor(rawCap / rules.lotSize) * rules.lotSize;
  return Math.min(remaining, cappedByLot);
}

/** BR-182…187: pure US matching against a single eligible bar. */
export function matchInternationalOrder(
  order: PendingUsOrder,
  bar: MatchBar,
  rules: UsRules,
): InternationalFillDraft | null {
  if (!isUnseenEligibleBar(order, bar)) {
    return null;
  }
  const remaining = order.quantity - order.filledQuantity;
  if (remaining <= 0 || bar.volume <= 0) {
    return null;
  }
  const quantity = capOrderQuantity(remaining, bar, rules);
  if (quantity <= 0) {
    return null;
  }
  if (order.type === "LO") {
    const limit = order.limitPrice;
    if (limit === null) {
      return null;
    }
    const touched = order.side === "buy" ? bar.low <= limit : bar.high >= limit;
    return touched ? { quantity, price: limit } : null;
  }
  return { quantity, price: marketFillPrice(order.side, bar.open, rules) };
}
