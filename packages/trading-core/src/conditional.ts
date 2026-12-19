import type { OrderSide, TickTable } from "@gemtrade/contracts";

import { instrumentRules, type RuleSet, type TradableInstrument } from "./rule-set.js";
import { isOnTick, tickSizeAt } from "./tick-size.js";

export type ConditionalKind = "stop_loss" | "take_profit";

export type ConditionalDraftIssue = "CONDITIONAL_TICK_SIZE" | "CONDITIONAL_OCO_ORDER";

export interface ConditionalDraftLeg {
  readonly kind: ConditionalKind;
  readonly triggerPrice: number;
  readonly limitPrice: number | null;
}

export type ConditionalDraftResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: ConditionalDraftIssue; readonly detail: string };

/** R1 for a sell (closing a long); mirrored for a buy (closing a short) — FR1. */
export function isConditionalTriggered(input: {
  readonly kind: ConditionalKind;
  readonly side: OrderSide;
  readonly triggerPrice: number;
  readonly bar: { readonly low: number; readonly high: number };
}): boolean {
  const fallsTo = input.bar.low <= input.triggerPrice;
  const risesTo = input.bar.high >= input.triggerPrice;
  const stopFiresOnFall = input.side === "sell";
  if (input.kind === "stop_loss") return stopFiresOnFall ? fallsTo : risesTo;
  return stopFiresOnFall ? risesTo : fallsTo;
}

export function closingSide(netQuantity: number): OrderSide | null {
  if (netQuantity > 0) return "sell";
  if (netQuantity < 0) return "buy";
  return null;
}

/**
 * FR2: a conditional only reduces the position it was placed against. Open orders already on the
 * closing side (a triggered sibling, a resting manual close) are subtracted first, so two closes
 * cannot together flip the position. `null` when flat, flipped, or nothing is left to close.
 */
export function reduceOnlyQuantity(input: {
  readonly quantity: number;
  readonly side: OrderSide;
  readonly netQuantity: number;
  readonly pendingCloseQuantity: number;
}): number | null {
  if (closingSide(input.netQuantity) !== input.side) return null;
  const closable = Math.abs(input.netQuantity) - input.pendingCloseQuantity;
  if (closable <= 0) return null;
  return Math.min(input.quantity, closable);
}

/**
 * R3: an attached exit follows its parent buy. `null` means the parent has not filled anything yet,
 * so the conditional must wait.
 */
export function conditionalTriggerQuantity(input: {
  readonly quantity: number;
  readonly parentFilledQty: number | null;
}): number | null {
  if (input.parentFilledQty === null) return input.quantity;
  if (input.parentFilledQty <= 0) return null;
  return Math.min(input.quantity, input.parentFilledQty);
}

/**
 * R6 / BR-139: shares still settling (T+2) defer the trigger; a shortfall that settlement cannot
 * cover triggers anyway so the placement rejects it (BR-135).
 */
export function settlementGate(input: {
  readonly quantity: number;
  readonly available: number;
  readonly pending: number;
}): "trigger" | "defer" {
  const coveredOnlyBySettlement = input.quantity > input.available && input.quantity <= input.available + input.pending;
  return coveredOnlyBySettlement ? "defer" : "trigger";
}

function tickIssue(label: string, price: number, tickTable: TickTable): ConditionalDraftResult | null {
  if (isOnTick(price, tickTable)) return null;
  const tick = tickSizeAt(price, tickTable);
  const down = price - (price % tick);
  return {
    ok: false,
    code: "CONDITIONAL_TICK_SIZE",
    detail: `${label} ${String(price)} is not on the ${String(tick)} tick; use ${String(down)} or ${String(down + tick)}.`,
  };
}

function ocoIssue(legs: readonly ConditionalDraftLeg[], side: OrderSide): ConditionalDraftResult | null {
  const stop = legs.find((leg) => leg.kind === "stop_loss");
  const take = legs.find((leg) => leg.kind === "take_profit");
  if (stop === undefined || take === undefined) return null;
  const ordered = side === "sell" ? stop.triggerPrice < take.triggerPrice : stop.triggerPrice > take.triggerPrice;
  if (ordered) return null;
  const relation = side === "sell" ? "below" : "above (closing a short position)";
  return {
    ok: false,
    code: "CONDITIONAL_OCO_ORDER",
    detail: `Stop-loss trigger ${String(stop.triggerPrice)} must be ${relation} take-profit trigger ${String(take.triggerPrice)}.`,
  };
}

/**
 * Tick and OCO checks against a tick table; the web ticket calls this with `TradingInfo.tickSizes`
 * so client and server run the same rules.
 */
export function checkConditionalLegs(input: {
  readonly legs: readonly ConditionalDraftLeg[];
  readonly tickTable: TickTable;
  readonly side: OrderSide;
}): ConditionalDraftResult {
  for (const leg of input.legs) {
    const triggerIssue = tickIssue("Trigger price", leg.triggerPrice, input.tickTable);
    if (triggerIssue !== null) return triggerIssue;
    const limitIssue = leg.limitPrice === null ? null : tickIssue("Limit price", leg.limitPrice, input.tickTable);
    if (limitIssue !== null) return limitIssue;
  }
  return ocoIssue(input.legs, input.side) ?? { ok: true };
}

/** Tick sizes come from the same table `basePolicy` / `derivativesPolicy` uses (one source of truth). */
export function validateConditionalDraft(input: {
  readonly legs: readonly ConditionalDraftLeg[];
  readonly instrument: TradableInstrument;
  readonly rules: RuleSet;
  readonly side: OrderSide;
}): ConditionalDraftResult {
  // instrumentRules throws for futures (base-only helper); futures ticks live in rules.futures.
  const tickTable =
    input.instrument.kind === "future" ? input.rules.futures.tickSizes : instrumentRules(input.instrument, input.rules).tickTable;
  return checkConditionalLegs({ legs: input.legs, tickTable, side: input.side });
}
