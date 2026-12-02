import type { FuturesRuleParams, OrderSide } from "@gemtrade/contracts";

import { assertSafeInt, BPS_DENOMINATOR, ceilBps } from "./money.js";

const DECIMAL_BASE = 10;
const HALF_DIVISOR = 2;
const TAX_BPS_SQUARE = BPS_DENOMINATOR * BPS_DENOMINATOR;

export interface FuturesContract {
  readonly symbol: string;
  readonly vndPerPriceUnit: number;
  readonly lastTradingDate: string;
}

export interface FuturesPositionState {
  readonly netQuantity: number;
  readonly avgPrice: number;
  readonly lastSettlePrice: number | null;
}

export interface FuturesExposure extends FuturesPositionState {
  readonly symbol: string;
  readonly markPrice: number | null;
  readonly vndPerPriceUnit: number;
}

export interface FuturesOpenOrder {
  readonly symbol: string;
  readonly side: OrderSide;
  readonly remainingQuantity: number;
  readonly marginPrice: number;
  readonly vndPerPriceUnit: number;
}

export interface FuturesAccountState {
  readonly cash: number;
  readonly positions: readonly FuturesExposure[];
  readonly openOrders: readonly FuturesOpenOrder[];
}

export interface MarginSnapshot {
  readonly netAsset: number;
  readonly unrealizedPnl: number;
  readonly marginInUse: number;
  readonly marginAvailable: number;
}

export function vndPerPriceUnit(input: {
  readonly multiplier: number;
  readonly priceScale: number;
}): number {
  const scaleFactor = DECIMAL_BASE ** input.priceScale;
  const value = input.multiplier / scaleFactor;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(
      `vndPerPriceUnit must be a positive integer (multiplier=${String(input.multiplier)}, priceScale=${String(input.priceScale)})`,
    );
  }
  return value;
}

export function futuresNotional(input: {
  readonly quantity: number;
  readonly price: number;
  readonly vndPerPriceUnit: number;
}): number {
  return assertSafeInt(
    input.quantity * input.price * input.vndPerPriceUnit,
    "futuresNotional",
  );
}

export function initialMargin(input: {
  readonly notional: number;
  readonly rules: Pick<FuturesRuleParams, "initialMarginBps">;
}): number {
  return ceilBps(input.notional, input.rules.initialMarginBps);
}

export function futuresFee(input: {
  readonly quantity: number;
  readonly rules: Pick<FuturesRuleParams, "feePerContract">;
}): number {
  return assertSafeInt(input.quantity * input.rules.feePerContract, "futuresFee");
}

export function futuresTax(input: {
  readonly notional: number;
  readonly rules: Pick<FuturesRuleParams, "taxBps" | "initialMarginBps">;
}): number {
  const numerator = assertSafeInt(
    input.notional * input.rules.taxBps * input.rules.initialMarginBps,
    "futuresTaxNumerator",
  );
  return Math.ceil(numerator / TAX_BPS_SQUARE);
}

/**
 * Contracts of an order that open new exposure. `pendingSameSideQuantity` is the remaining
 * quantity of the account's open orders on the same contract and side: those already claim
 * the position's closing capacity, so stacked "closing" orders cannot each count as free.
 */
export function openingQuantity(input: {
  readonly side: OrderSide;
  readonly quantity: number;
  readonly netQuantity: number;
  readonly pendingSameSideQuantity?: number;
}): number {
  const signedDelta = input.side === "buy" ? input.quantity : -input.quantity;
  const sameDirection =
    input.netQuantity === 0 || Math.sign(input.netQuantity) === Math.sign(signedDelta);
  if (sameDirection) {
    return input.quantity;
  }
  const closeable = Math.max(0, Math.abs(input.netQuantity) - (input.pendingSameSideQuantity ?? 0));
  return Math.max(0, input.quantity - closeable);
}

function nextPositionOnAdd(
  position: FuturesPositionState,
  fill: { readonly quantity: number; readonly price: number },
  nextNet: number,
): FuturesPositionState {
  const absPrevious = Math.abs(position.netQuantity);
  const absNext = Math.abs(nextNet);
  const totalWeighted = assertSafeInt(
    absPrevious * position.avgPrice + fill.quantity * fill.price,
    "futuresAvgWeighted",
  );
  const avgPrice = Math.floor((totalWeighted + Math.floor(absNext / HALF_DIVISOR)) / absNext);
  return { netQuantity: nextNet, avgPrice, lastSettlePrice: position.lastSettlePrice };
}

export function applyFuturesFill(input: {
  readonly position: FuturesPositionState;
  readonly fill: { readonly side: OrderSide; readonly quantity: number; readonly price: number };
  readonly vndPerPriceUnit: number;
}): {
  readonly next: FuturesPositionState;
  readonly closedQuantity: number;
  readonly realizedPnl: number;
} {
  const { position, fill, vndPerPriceUnit: vpu } = input;
  const signedFill = fill.side === "buy" ? fill.quantity : -fill.quantity;
  const net = position.netQuantity;
  const isClosing = net !== 0 && Math.sign(net) !== Math.sign(signedFill);
  const closedQuantity = isClosing ? Math.min(Math.abs(net), fill.quantity) : 0;
  const refPrice = position.lastSettlePrice ?? position.avgPrice;
  const realizedPnl =
    closedQuantity === 0
      ? 0
      : assertSafeInt((fill.price - refPrice) * closedQuantity * vpu * Math.sign(net), "realizedPnl");
  const nextNet = net + signedFill;

  if (closedQuantity === 0) {
    return { next: nextPositionOnAdd(position, fill, nextNet), closedQuantity, realizedPnl };
  }
  if (nextNet === 0) {
    return { next: { netQuantity: 0, avgPrice: 0, lastSettlePrice: null }, closedQuantity, realizedPnl };
  }
  if (Math.sign(nextNet) === Math.sign(net)) {
    return {
      next: { netQuantity: nextNet, avgPrice: position.avgPrice, lastSettlePrice: position.lastSettlePrice },
      closedQuantity,
      realizedPnl,
    };
  }
  return {
    next: { netQuantity: nextNet, avgPrice: fill.price, lastSettlePrice: null },
    closedQuantity,
    realizedPnl,
  };
}

export function marginSnapshot(input: {
  readonly account: FuturesAccountState;
  readonly rules: FuturesRuleParams;
}): MarginSnapshot {
  const { account, rules } = input;
  let unrealizedPnl = 0;
  let marginInUse = 0;

  for (const pos of account.positions) {
    if (pos.netQuantity === 0) continue;
    const mark = pos.markPrice ?? pos.lastSettlePrice ?? pos.avgPrice;
    const refPrice = pos.lastSettlePrice ?? pos.avgPrice;
    unrealizedPnl = assertSafeInt(
      unrealizedPnl + (mark - refPrice) * pos.netQuantity * pos.vndPerPriceUnit,
      "unrealizedPnl",
    );
    const posNotional = futuresNotional({
      quantity: Math.abs(pos.netQuantity),
      price: mark,
      vndPerPriceUnit: pos.vndPerPriceUnit,
    });
    marginInUse = assertSafeInt(
      marginInUse + initialMargin({ notional: posNotional, rules }),
      "positionMargin",
    );
  }

  for (const openOrder of account.openOrders) {
    if (openOrder.remainingQuantity <= 0) continue;
    const orderNotional = futuresNotional({
      quantity: openOrder.remainingQuantity,
      price: openOrder.marginPrice,
      vndPerPriceUnit: openOrder.vndPerPriceUnit,
    });
    marginInUse = assertSafeInt(
      marginInUse + initialMargin({ notional: orderNotional, rules }),
      "openOrderMargin",
    );
  }

  const netAsset = assertSafeInt(account.cash + unrealizedPnl, "netAsset");
  return {
    netAsset,
    unrealizedPnl,
    marginInUse,
    marginAvailable: netAsset - marginInUse,
  };
}

export function markToMarket(input: {
  readonly position: FuturesPositionState;
  readonly settlePrice: number;
  readonly vndPerPriceUnit: number;
}): { readonly pnl: number; readonly next: FuturesPositionState } {
  const { position, settlePrice, vndPerPriceUnit: vpu } = input;
  const refPrice = position.lastSettlePrice ?? position.avgPrice;
  const rawPnl =
    position.netQuantity === 0
      ? 0
      : assertSafeInt((settlePrice - refPrice) * position.netQuantity * vpu, "markToMarketPnl");
  const pnl = rawPnl === 0 ? 0 : rawPnl;
  return {
    pnl,
    next: {
      netQuantity: position.netQuantity,
      avgPrice: position.avgPrice,
      lastSettlePrice: settlePrice,
    },
  };
}

/**
 * Final cash settlement P&L at contract expiry (BR-55). No fee and no tax are charged.
 * Performs integer arithmetic in index units and throws RangeError if `indexPriceScale < contract.priceScale`
 * or if the resulting VND amount is not a safe integer.
 */
export function finalSettlementPnl(input: {
  readonly position: FuturesPositionState;
  readonly indexClose: number;
  readonly indexPriceScale: number;
  readonly contract: { readonly priceScale: number; readonly multiplier: number };
}): number {
  const { position, indexClose, indexPriceScale, contract } = input;
  if (indexPriceScale < contract.priceScale) {
    throw new RangeError(
      `indexPriceScale (${String(indexPriceScale)}) must be >= contract.priceScale (${String(contract.priceScale)})`,
    );
  }
  if (position.netQuantity === 0) {
    return 0;
  }
  const refPrice = position.lastSettlePrice ?? position.avgPrice;
  const scaleDiffFactor = DECIMAL_BASE ** (indexPriceScale - contract.priceScale);
  const scaledReference = assertSafeInt(refPrice * scaleDiffFactor, "finalSettlementScaledRef");
  const diff = assertSafeInt(indexClose - scaledReference, "finalSettlementDiff");
  const numerator = assertSafeInt(
    diff * position.netQuantity * contract.multiplier,
    "finalSettlementNumerator",
  );
  const indexScaleFactor = DECIMAL_BASE ** indexPriceScale;
  const pnl = assertSafeInt(numerator / indexScaleFactor, "finalSettlementPnl");
  return pnl === 0 ? 0 : pnl;
}
