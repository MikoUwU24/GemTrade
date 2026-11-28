import type { MatchingRuleParams, OrderSide, OrderType } from "@gemtrade/contracts";

import { isAtoLapsedAt } from "./auction.js";
import { tradingDateOf } from "./market-clock.js";
import { BPS_DENOMINATOR, ceilBps, floorBps } from "./money.js";
import type { PriceLimits } from "./price-limits.js";

export interface BarInput {
  readonly startMs: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

export interface MatchableOrder {
  readonly side: OrderSide;
  readonly type: OrderType;
  readonly quantity: number;
  readonly filledQuantity: number;
  readonly limitPrice: number | null;
  readonly eligibleFromMs: number;
  readonly tradingDate: string;
}

export interface MatchingContext {
  readonly lotSize: number;
  readonly matching: MatchingRuleParams;
  readonly limits: PriceLimits;
}

export interface FillDraft {
  readonly barStartMs: number;
  readonly quantity: number;
  readonly price: number;
}

function capQuantity(remaining: number, barVolume: number, context: MatchingContext): number {
  const maxParticipation = floorBps(barVolume, context.matching.volumeParticipationBps);
  const cappedByLot = Math.floor(maxParticipation / context.lotSize) * context.lotSize;
  return Math.min(remaining, cappedByLot);
}

function slippedPrice(price: number, side: OrderSide, context: MatchingContext): number {
  const { marketSlippageBps } = context.matching;
  if (side === "buy") {
    return Math.min(context.limits.ceil, ceilBps(price, BPS_DENOMINATOR + marketSlippageBps));
  }
  return Math.max(context.limits.floor, floorBps(price, BPS_DENOMINATOR - marketSlippageBps));
}

/**
 * An auction print cannot lie outside the day's band; a bar that does comes from
 * stale limits or bad data. Clamping keeps a buy at or below its hold price
 * (ATO/ATC buys hold at the ceiling), so the fill never debits beyond the hold.
 */
function clampToLimits(price: number, limits: PriceLimits): number {
  return Math.min(limits.ceil, Math.max(limits.floor, price));
}

function matchLimitOrder(order: MatchableOrder, bar: BarInput, context: MatchingContext): FillDraft | null {
  const limit = order.limitPrice;
  if (limit === null) return null;
  const touched = order.side === "buy" ? bar.low <= limit : bar.high >= limit;
  if (!touched) return null;
  const remaining = order.quantity - order.filledQuantity;
  const quantity = capQuantity(remaining, bar.volume, context);
  return quantity === 0 ? null : { barStartMs: bar.startMs, quantity, price: limit };
}

export function matchOrderOnBar(input: {
  readonly order: MatchableOrder;
  readonly bar: BarInput;
  readonly context: MatchingContext;
}): FillDraft | null {
  const { order, bar, context } = input;
  if (bar.startMs < order.eligibleFromMs || tradingDateOf(new Date(bar.startMs)) !== order.tradingDate) {
    return null;
  }
  const remaining = order.quantity - order.filledQuantity;
  if (remaining <= 0 || bar.volume <= 0) return null;

  switch (order.type) {
    case "ATO": {
      if (isAtoLapsedAt({ tradingDate: order.tradingDate, atMs: bar.startMs })) return null;
      return { barStartMs: bar.startMs, quantity: remaining, price: clampToLimits(bar.open, context.limits) };
    }
    case "ATC": {
      return { barStartMs: bar.startMs, quantity: remaining, price: clampToLimits(bar.close, context.limits) };
    }
    case "LO": {
      return matchLimitOrder(order, bar, context);
    }
    case "MKT": {
      const quantity = capQuantity(remaining, bar.volume, context);
      if (quantity === 0) return null;
      return { barStartMs: bar.startMs, quantity, price: slippedPrice(bar.close, order.side, context) };
    }
  }
}

export function matchMarketOrderNow(input: {
  readonly order: MatchableOrder;
  readonly lastPrice: number;
  readonly referenceBar: BarInput;
  readonly context: MatchingContext;
}): FillDraft | null {
  const { order, lastPrice, referenceBar, context } = input;
  if (
    order.type !== "MKT" ||
    order.filledQuantity !== 0 ||
    referenceBar.volume <= 0 ||
    tradingDateOf(new Date(referenceBar.startMs)) !== order.tradingDate
  ) {
    return null;
  }
  const quantity = capQuantity(order.quantity, referenceBar.volume, context);
  if (quantity === 0) return null;
  return {
    barStartMs: referenceBar.startMs,
    quantity,
    price: slippedPrice(lastPrice, order.side, context),
  };
}
