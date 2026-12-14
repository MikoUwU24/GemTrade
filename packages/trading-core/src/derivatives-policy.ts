import type { Currency, FuturesRuleParams, OrderSide, SessionPhase } from "@gemtrade/contracts";

import {
  applyFuturesFill,
  type FuturesAccountState,
  type FuturesContract,
  type FuturesPositionState,
  futuresFee,
  futuresNotional,
  futuresTax,
  initialMargin,
  marginSnapshot,
  openingQuantity,
} from "./futures.js";
import {
  derivativesOpeningPostings,
  nonZeroPostings,
  type PostingDraft,
  SYSTEM_ACCOUNT_ID,
  VN_CASH_UNIT,
} from "./ledger.js";
import type { OrderDraft } from "./policy.js";
import { isWithinLimits, type PriceLimits } from "./price-limits.js";
import type { TradableInstrument } from "./rule-set.js";
import { phaseRejection } from "./session.js";
import { isOnTick, tickSizeAt } from "./tick-size.js";

export type FuturesOrderRejectCode =
  | "ORDER_SESSION_CLOSED"
  | "ORDER_TYPE_PHASE_MISMATCH"
  | "ORDER_PRICE_TICK_INVALID"
  | "ORDER_PRICE_OUT_OF_BAND"
  | "ORDER_QUANTITY_LOT_INVALID"
  | "ORDER_INSTRUMENT_NOT_TRADABLE"
  | "ORDER_MARGIN_INSUFFICIENT"
  | "ORDER_TYPE_NOT_SUPPORTED";

export interface FuturesOrderCheckInput {
  readonly draft: OrderDraft;
  readonly instrument: TradableInstrument;
  readonly phase: SessionPhase;
  readonly limits: PriceLimits;
  readonly rules: FuturesRuleParams;
  readonly contract: FuturesContract;
  readonly account: FuturesAccountState;
  readonly netQuantity: number;
}

export type FuturesOrderCheckResult =
  | { readonly ok: true; readonly marginPrice: number; readonly requiredMargin: number }
  | { readonly ok: false; readonly code: FuturesOrderRejectCode; readonly detail: string };

export interface FuturesFillInput {
  readonly accountId: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly fill: { readonly quantity: number; readonly price: number };
  readonly position: FuturesPositionState;
  readonly contract: FuturesContract;
  readonly rules: FuturesRuleParams;
}

export interface FuturesFillOutcome {
  readonly postings: readonly PostingDraft[];
  readonly fee: number;
  readonly tax: number;
  readonly realizedPnl: number;
  readonly next: FuturesPositionState;
}

export interface DerivativesPolicy {
  readonly kind: "derivatives";
  readonly cashUnit: Currency;
  allowsInstrument(kind: TradableInstrument["kind"]): boolean;
  checkOrder(input: FuturesOrderCheckInput): FuturesOrderCheckResult;
  fillPostings(input: FuturesFillInput): FuturesFillOutcome;
  openingPostings(input: { readonly accountId: string; readonly initialCash: number }): readonly PostingDraft[];
}

function reject(code: FuturesOrderRejectCode, detail: string): FuturesOrderCheckResult {
  return { ok: false, code, detail };
}

function checkInstrumentAndType(input: FuturesOrderCheckInput): FuturesOrderCheckResult | null {
  const { instrument, draft, phase } = input;
  if (instrument.kind !== "future" || instrument.status !== "listed") {
    return reject("ORDER_INSTRUMENT_NOT_TRADABLE", `Instrument ${instrument.symbol} is not tradable.`);
  }
  if (draft.type !== "LO" && draft.type !== "MKT") {
    return reject("ORDER_TYPE_NOT_SUPPORTED", `Order type ${draft.type} is not supported for futures.`);
  }
  const phaseError = phaseRejection(phase, draft.type);
  if (phaseError !== null) {
    return reject(phaseError, `Order type ${draft.type} is not allowed in phase ${phase}.`);
  }
  return null;
}

function checkLotAndPrice(input: FuturesOrderCheckInput): FuturesOrderCheckResult | null {
  const { draft, rules, limits } = input;
  if (draft.quantity <= 0 || draft.quantity % rules.lotSize !== 0) {
    return reject(
      "ORDER_QUANTITY_LOT_INVALID",
      `Quantity ${String(draft.quantity)} must be a multiple of lot size ${String(rules.lotSize)}.`,
    );
  }
  if (draft.type !== "LO") {
    return null;
  }
  const price = draft.limitPrice;
  if (price === null || !isOnTick(price, rules.tickSizes)) {
    const tick = tickSizeAt(price ?? 0, rules.tickSizes);
    return reject("ORDER_PRICE_TICK_INVALID", `Price ${String(price)} is not on tick ${String(tick)}.`);
  }
  if (!isWithinLimits(price, limits)) {
    return reject(
      "ORDER_PRICE_OUT_OF_BAND",
      `Price ${String(price)} must be between ${String(limits.floor)} and ${String(limits.ceil)}.`,
    );
  }
  return null;
}

function pendingQuantityOn(
  account: FuturesAccountState,
  target: { readonly symbol: string; readonly side: OrderSide },
): number {
  return account.openOrders
    .filter((order) => order.symbol === target.symbol && order.side === target.side)
    .reduce((sum, order) => sum + Math.max(0, order.remainingQuantity), 0);
}

function checkOrder(input: FuturesOrderCheckInput): FuturesOrderCheckResult {
  const early = checkInstrumentAndType(input);
  if (early !== null) return early;

  const lotOrPrice = checkLotAndPrice(input);
  if (lotOrPrice !== null) return lotOrPrice;

  const { draft, limits, rules, contract, account, netQuantity } = input;
  const marginPrice = draft.type === "LO" ? draft.limitPrice! : limits.ceil;
  const opening = openingQuantity({
    side: draft.side,
    quantity: draft.quantity,
    netQuantity,
    pendingSameSideQuantity: pendingQuantityOn(account, { symbol: contract.symbol, side: draft.side }),
  });
  const requiredMargin =
    opening === 0
      ? 0
      : initialMargin({
          notional: futuresNotional({
            quantity: opening,
            price: marginPrice,
            vndPerPriceUnit: contract.vndPerPriceUnit,
          }),
          rules,
        });
  // opening === 0 means the order only closes exposure no other open order already closes,
  // so it is accepted even while margin available is negative (it can only reduce risk).
  const snapshot = marginSnapshot({ account, rules });
  if (opening > 0 && snapshot.marginAvailable < requiredMargin) {
    return reject(
      "ORDER_MARGIN_INSUFFICIENT",
      `Required margin ${String(requiredMargin)} VND exceeds available ${String(snapshot.marginAvailable)} VND.`,
    );
  }
  return { ok: true, marginPrice, requiredMargin };
}

function fillPostings(input: FuturesFillInput): FuturesFillOutcome {
  const { accountId, symbol, side, fill, position, contract, rules } = input;
  const applied = applyFuturesFill({
    position,
    fill: { side, quantity: fill.quantity, price: fill.price },
    vndPerPriceUnit: contract.vndPerPriceUnit,
  });
  const notional = futuresNotional({
    quantity: fill.quantity,
    price: fill.price,
    vndPerPriceUnit: contract.vndPerPriceUnit,
  });
  const fee = futuresFee({ quantity: fill.quantity, rules });
  const tax = futuresTax({ notional, rules });
  const signedQty = side === "buy" ? fill.quantity : -fill.quantity;
  const cashDelta = applied.realizedPnl - fee - tax;
  const unit = derivativesPolicy.cashUnit;

  const postings = nonZeroPostings([
    { accountId, bucket: "fut.position", unit: symbol, amount: signedQty, availableOn: null },
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: symbol, amount: -signedQty, availableOn: null },
    { accountId, bucket: "fut.cash", unit, amount: cashDelta, availableOn: null },
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.mtm", unit, amount: -applied.realizedPnl, availableOn: null },
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.fees", unit, amount: fee, availableOn: null },
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.tax", unit, amount: tax, availableOn: null },
  ]);

  return {
    postings,
    fee,
    tax,
    realizedPnl: applied.realizedPnl,
    next: applied.next,
  };
}

export function markToMarketPostings(input: {
  readonly accountId: string;
  readonly symbol: string;
  readonly pnl: number;
}): readonly PostingDraft[] {
  return nonZeroPostings([
    {
      accountId: input.accountId,
      bucket: "fut.cash",
      unit: derivativesPolicy.cashUnit,
      amount: input.pnl,
      availableOn: null,
    },
    {
      accountId: SYSTEM_ACCOUNT_ID,
      bucket: "sys.mtm",
      unit: derivativesPolicy.cashUnit,
      amount: -input.pnl,
      availableOn: null,
    },
  ]);
}

export const derivativesPolicy: DerivativesPolicy = {
  kind: "derivatives",
  cashUnit: VN_CASH_UNIT,
  allowsInstrument: (kind) => kind === "future",
  checkOrder,
  fillPostings,
  openingPostings: (input) => derivativesOpeningPostings({ ...input, cashUnit: derivativesPolicy.cashUnit }),
};
