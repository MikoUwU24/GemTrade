import type { UsFeeRuleParams, WalletCurrency } from "@gemtrade/contracts";

import { FillAboveHoldPriceError } from "./base-policy.js";
import {
  buyFillPostings,
  holdPostings,
  releasePostings,
  sellFillPostings,
  settlementPostings,
} from "./equity-postings.js";
import { assertSafeInt, BPS_DENOMINATOR, ceilBps } from "./money.js";
import type {
  AccountPolicy,
  FillInput,
  FillOutcome,
  OrderCheckInput,
  OrderCheckResult,
  OrderRejectCode,
} from "./policy.js";
import type { PriceLimits } from "./price-limits.js";
import type { RuleSet, TradableInstrument } from "./rule-set.js";
import { isOnTick, tickSizeAt } from "./tick-size.js";

const PER_MILLION_DENOMINATOR = 1_000_000n;
const ONE_BIGINT = 1n;
const INTERNATIONAL_ALLOWED_KINDS = new Set<TradableInstrument["kind"]>(["stock", "etf"]);
const US_EXCHANGES = new Set<TradableInstrument["exchange"]>(["NYSE", "NASDAQ"]);

export type InternationalOrderCheckInput = OrderCheckInput<Pick<PriceLimits, "ref">, Pick<RuleSet, "us" | "usFees">>;
export type InternationalFillInput = FillInput<UsFeeRuleParams>;
export type InternationalPolicy = AccountPolicy<UsFeeRuleParams, Pick<PriceLimits, "ref">, Pick<RuleSet, "us" | "usFees">>;

export function usBuyFee(notional: number, fees: UsFeeRuleParams): number {
  return ceilBps(notional, fees.buyFeeBps);
}

export function usSellFee(notional: number, fees: UsFeeRuleParams): number {
  return ceilBps(notional, fees.sellFeeBps);
}

/** Integer SEC Section 31 sell fee: ceil(notional × secFeeSellPerMillion / 1e6). */
export function usSecFee(notional: number, fees: UsFeeRuleParams): number {
  assertSafeInt(notional, "usSecFeeNotional");
  assertSafeInt(fees.secFeeSellPerMillion, "secFeeSellPerMillion");
  if (notional < 0 || fees.secFeeSellPerMillion < 0) {
    throw new RangeError(
      `usSecFee inputs must be non-negative (notional=${String(notional)}, perMillion=${String(fees.secFeeSellPerMillion)})`,
    );
  }
  const product = BigInt(notional) * BigInt(fees.secFeeSellPerMillion);
  const fee = (product + PER_MILLION_DENOMINATOR - ONE_BIGINT) / PER_MILLION_DENOMINATOR;
  return assertSafeInt(Number(fee), "usSecFee");
}

export function estimateUsBuyHold(input: {
  readonly quantity: number;
  readonly price: number;
  readonly lotSize: number;
  readonly fees: UsFeeRuleParams;
}): number {
  const { quantity, price, lotSize, fees } = input;
  const principal = assertSafeInt(quantity * price, "usBuyHoldPrincipal");
  const lots = quantity / lotSize;
  const feePerLot = usBuyFee(assertSafeInt(lotSize * price, "usBuyHoldLotPrincipal"), fees);
  return assertSafeInt(principal + lots * feePerLot, "usBuyHoldTotal");
}

function reject(code: OrderRejectCode, detail: string): OrderCheckResult {
  return { ok: false, code, detail };
}

function checkInstrumentAndPhase(input: InternationalOrderCheckInput): OrderCheckResult | null {
  const { instrument, phase, draft } = input;
  if (
    !INTERNATIONAL_ALLOWED_KINDS.has(instrument.kind) ||
    instrument.status !== "listed" ||
    !US_EXCHANGES.has(instrument.exchange)
  ) {
    return reject("ORDER_INSTRUMENT_NOT_TRADABLE", `Instrument ${instrument.symbol} is not tradable.`);
  }
  if (phase !== "CONT") {
    return reject("ORDER_SESSION_CLOSED", `International session is closed in phase ${phase}.`);
  }
  if (draft.type !== "LO" && draft.type !== "MKT") {
    return reject("ORDER_TYPE_PHASE_MISMATCH", `Order type ${draft.type} is not allowed for international orders.`);
  }
  return null;
}

function checkLotAndPrice(input: InternationalOrderCheckInput): OrderCheckResult | null {
  const { draft, limits, rules } = input;
  const us = rules.us;
  if (!Number.isSafeInteger(draft.quantity) || draft.quantity <= 0 || draft.quantity % us.lotSize !== 0) {
    return reject(
      "ORDER_QUANTITY_LOT_INVALID",
      `Quantity ${String(draft.quantity)} must be a multiple of lot size ${String(us.lotSize)}.`,
    );
  }
  if (draft.type === "MKT") {
    if (!Number.isSafeInteger(limits.ref) || limits.ref < us.minTradablePrice) {
      return reject(
        "ORDER_PRICE_OUT_OF_BAND",
        `Reference price ${String(limits.ref)} is below minimum tradable price ${String(us.minTradablePrice)}.`,
      );
    }
    return null;
  }
  const price = draft.limitPrice;
  if (price === null || !Number.isSafeInteger(price)) {
    return reject("ORDER_PRICE_TICK_INVALID", "Limit price is required for LO orders.");
  }
  if (price < us.minTradablePrice) {
    return reject(
      "ORDER_PRICE_OUT_OF_BAND",
      `Price ${String(price)} is below minimum tradable price ${String(us.minTradablePrice)}.`,
    );
  }
  if (!isOnTick(price, us.tickSizes)) {
    const tick = tickSizeAt(price, us.tickSizes);
    const down = price - (price % tick);
    return reject(
      "ORDER_PRICE_TICK_INVALID",
      `Price ${String(price)} is not on the ${String(tick)} tick; use ${String(down)} or ${String(down + tick)}.`,
    );
  }
  return null;
}

/**
 * US LO orders have no price band, so the hold can pass 2^53 cents; that is an unaffordable order
 * (`null`), not a server error (C-F3).
 */
function usBuyHoldOrNull(input: InternationalOrderCheckInput): { holdPrice: number; holdCash: number } | null {
  const { draft, limits, rules } = input;
  try {
    const holdPrice =
      draft.type === "LO" ? draft.limitPrice! : ceilBps(limits.ref, BPS_DENOMINATOR + rules.us.mktHoldBps);
    const holdCash = estimateUsBuyHold({
      quantity: draft.quantity,
      price: holdPrice,
      lotSize: rules.us.lotSize,
      fees: rules.usFees,
    });
    return { holdPrice, holdCash };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function checkOrder(input: InternationalOrderCheckInput): OrderCheckResult {
  const early = checkInstrumentAndPhase(input);
  if (early !== null) return early;

  const lotOrPrice = checkLotAndPrice(input);
  if (lotOrPrice !== null) return lotOrPrice;

  const { draft, limits, balances } = input;
  if (draft.side === "sell") {
    if (draft.quantity > balances.positionAvailable) {
      return reject(
        "ORDER_POSITION_INSUFFICIENT",
        `Available shares ${String(balances.positionAvailable)} is less than ${String(draft.quantity)}.`,
      );
    }
    return { ok: true, holdPrice: null, holdCash: 0 };
  }
  const hold = usBuyHoldOrNull(input);
  if (hold === null) {
    return reject(
      "ORDER_CASH_INSUFFICIENT",
      `Order value ${String(draft.quantity)} × ${String(draft.limitPrice ?? limits.ref)} exceeds the largest supported amount.`,
    );
  }
  const { holdPrice, holdCash } = hold;
  if (holdCash > balances.cashAvailable) {
    return reject(
      "ORDER_CASH_INSUFFICIENT",
      `Required cash ${String(holdCash)} exceeds available ${String(balances.cashAvailable)}.`,
    );
  }
  return { ok: true, holdPrice, holdCash };
}

function fillBuyPostings(input: InternationalFillInput, cashUnit: WalletCurrency): FillOutcome {
  const { fill, order, fees, lotSize } = input;
  if (order.holdPrice === null || fill.price > order.holdPrice) {
    throw new FillAboveHoldPriceError({ price: fill.price, holdPrice: order.holdPrice });
  }
  const cost = assertSafeInt(fill.quantity * fill.price, "fillBuyCost");
  const fee = usBuyFee(cost, fees);
  const completesOrder = order.filledQuantity + fill.quantity === order.quantity;
  const perFillBound = estimateUsBuyHold({ quantity: fill.quantity, price: order.holdPrice, lotSize, fees });
  const cashReleased = completesOrder ? order.heldCashRemaining : Math.min(order.heldCashRemaining, perFillBound);
  return buyFillPostings(input, cashUnit, { cost, fee, cashReleased });
}

function fillSellPostings(input: InternationalFillInput, cashUnit: WalletCurrency): FillOutcome {
  const { fill, fees } = input;
  const cost = assertSafeInt(fill.quantity * fill.price, "fillSellCost");
  const fee = usSellFee(cost, fees);
  const tax = usSecFee(cost, fees);
  return sellFillPostings(input, cashUnit, { cost, fee, tax });
}

export function internationalPolicyFor(currency: WalletCurrency): InternationalPolicy {
  return {
    kind: "international",
    cashUnit: currency,
    allowsInstrument: (kind) => INTERNATIONAL_ALLOWED_KINDS.has(kind),
    checkOrder,
    holdPostings: (input) => holdPostings(input, currency),
    fillPostings: (input) =>
      input.side === "buy" ? fillBuyPostings(input, currency) : fillSellPostings(input, currency),
    releasePostings: (input) => releasePostings(input, currency),
    settlementPostings,
  };
}

export const internationalPolicy: InternationalPolicy = internationalPolicyFor("USD");
