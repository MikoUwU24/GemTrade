import type { FuturesRuleParams, OrderSide } from "@gemtrade/contracts";

import {
  type FuturesAccountState,
  type FuturesExposure,
  type MarginSnapshot,
  marginSnapshot,
} from "./futures.js";
import { assertSafeInt, floorRatioBps } from "./money.js";

export type MarginRiskLevel = "ok" | "warn" | "liquidate" | "insolvent";

export interface LiquidationStep {
  readonly symbol: string;
  readonly side: OrderSide;
  readonly quantity: number;
}

/**
 * Margin utilization in basis points (`floor(marginInUse * 10_000 / netAsset)`).
 * Returns `null` when `netAsset <= 0` (insolvent), and `0` when `marginInUse === 0`.
 */
export function marginUtilizationBps(
  snapshot: Pick<MarginSnapshot, "netAsset" | "marginInUse">,
): number | null {
  if (snapshot.netAsset <= 0) {
    return null;
  }
  if (snapshot.marginInUse === 0) {
    return 0;
  }
  return floorRatioBps(snapshot.marginInUse, snapshot.netAsset);
}

export function assessMarginRisk(input: {
  readonly snapshot: Pick<MarginSnapshot, "netAsset" | "marginInUse">;
  readonly rules: Pick<FuturesRuleParams, "marginWarnBps" | "marginLiquidateBps">;
}): MarginRiskLevel {
  const utilizationBps = marginUtilizationBps(input.snapshot);
  if (utilizationBps === null) {
    return "insolvent";
  }
  if (utilizationBps >= input.rules.marginLiquidateBps) {
    return "liquidate";
  }
  if (utilizationBps >= input.rules.marginWarnBps) {
    return "warn";
  }
  return "ok";
}

function positionUnrealizedPnl(pos: FuturesExposure): number {
  const mark = pos.markPrice ?? pos.lastSettlePrice ?? pos.avgPrice;
  const refPrice = pos.lastSettlePrice ?? pos.avgPrice;
  return assertSafeInt(
    (mark - refPrice) * pos.netQuantity * pos.vndPerPriceUnit,
    "positionUnrealizedPnl",
  );
}

function closeAtMark(
  pos: FuturesExposure,
  quantity: number,
): { readonly next: FuturesExposure; readonly realizedPnl: number } {
  const mark = pos.markPrice ?? pos.lastSettlePrice ?? pos.avgPrice;
  const refPrice = pos.lastSettlePrice ?? pos.avgPrice;
  const direction = Math.sign(pos.netQuantity);
  const realizedPnl = assertSafeInt(
    (mark - refPrice) * quantity * direction * pos.vndPerPriceUnit,
    "liquidationProjectedPnl",
  );
  return {
    next: {
      ...pos,
      netQuantity: pos.netQuantity - direction * quantity,
    },
    realizedPnl,
  };
}

function projectPendingLiquidations(
  account: FuturesAccountState,
  pendingLiquidations: readonly LiquidationStep[],
): { readonly cash: number; readonly positions: FuturesExposure[] } {
  let cash = account.cash;
  const positions = account.positions.map((pos) => ({ ...pos }));

  for (const step of pendingLiquidations) {
    const index = positions.findIndex((pos) => pos.symbol === step.symbol);
    if (index === -1) continue;
    const pos = positions[index]!;
    if (pos.netQuantity === 0) continue;
    const closeSide: OrderSide = pos.netQuantity > 0 ? "sell" : "buy";
    if (step.side !== closeSide) continue;
    const closeQty = Math.min(Math.abs(pos.netQuantity), step.quantity);
    if (closeQty <= 0) continue;
    const closed = closeAtMark(pos, closeQty);
    positions[index] = closed.next;
    cash = assertSafeInt(cash + closed.realizedPnl, "projectedCash");
  }

  return { cash, positions };
}

function isWorseCandidate(candidate: FuturesExposure, currentBest: FuturesExposure): boolean {
  const candidatePnl = positionUnrealizedPnl(candidate);
  const bestPnl = positionUnrealizedPnl(currentBest);
  if (candidatePnl !== bestPnl) {
    return candidatePnl < bestPnl;
  }
  const candidateAbs = Math.abs(candidate.netQuantity);
  const bestAbs = Math.abs(currentBest.netQuantity);
  if (candidateAbs !== bestAbs) {
    return candidateAbs > bestAbs;
  }
  return candidate.symbol < currentBest.symbol;
}

function findWorstOpenIndex(positions: readonly FuturesExposure[]): number {
  let bestIndex = -1;
  for (let index = 0; index < positions.length; index++) {
    const candidate = positions[index]!;
    if (candidate.netQuantity === 0) continue;
    if (bestIndex === -1 || isWorseCandidate(candidate, positions[bestIndex]!)) {
      bestIndex = index;
    }
  }
  return bestIndex;
}

/**
 * Plans forced-liquidation market orders to bring a breaching derivatives account back to `ok`
 * (or completely flat if insolvent).
 *
 * - Ignores `account.openOrders` (caller cancels user open orders first).
 * - Treats `pendingLiquidations` as already closed at mark price.
 * - Repeatedly closes 1 contract from the open position with the most negative unrealized P&L
 *   (tie-breakers: larger `|netQuantity|`, then symbol ascending) until `assessMarginRisk` is `ok`
 *   or no open positions remain, merging steps per symbol.
 * - Fees and taxes are intentionally ignored in this projection.
 */
export function planLiquidation(input: {
  readonly account: FuturesAccountState;
  readonly pendingLiquidations: readonly LiquidationStep[];
  readonly rules: FuturesRuleParams;
}): readonly LiquidationStep[] {
  const { account, pendingLiquidations, rules } = input;
  const projected = projectPendingLiquidations(account, pendingLiquidations);
  let cash = projected.cash;
  const positions = projected.positions;

  let level = assessMarginRisk({
    snapshot: marginSnapshot({ account: { cash, positions, openOrders: [] }, rules }),
    rules,
  });
  if (level === "ok" || level === "warn") {
    return [];
  }

  const stepsBySymbol = new Map<string, { readonly side: OrderSide; quantity: number }>();

  while (level !== "ok") {
    const worstIndex = findWorstOpenIndex(positions);
    if (worstIndex === -1) {
      break;
    }
    const worst = positions[worstIndex]!;
    const side: OrderSide = worst.netQuantity > 0 ? "sell" : "buy";
    const closed = closeAtMark(worst, 1);
    positions[worstIndex] = closed.next;
    cash = assertSafeInt(cash + closed.realizedPnl, "projectedCash");

    const existing = stepsBySymbol.get(worst.symbol);
    if (existing === undefined) {
      stepsBySymbol.set(worst.symbol, { side, quantity: 1 });
    } else {
      existing.quantity += 1;
    }

    level = assessMarginRisk({
      snapshot: marginSnapshot({ account: { cash, positions, openOrders: [] }, rules }),
      rules,
    });
  }

  return [...stepsBySymbol.entries()].map(([symbol, entry]) => ({
    symbol,
    side: entry.side,
    quantity: entry.quantity,
  }));
}
