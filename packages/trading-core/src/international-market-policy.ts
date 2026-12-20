import { INTERNATIONAL_MARKETS, type IntlFeeRuleParams, quoteUnitsOf, type WalletCurrency } from "@gemtrade/contracts";

import { FillAboveHoldPriceError } from "./base-policy.js";
import {
  buyFillPostings,
  holdPostings,
  releasePostings,
  sellFillPostings,
  settlementPostings,
} from "./equity-postings.js";
import { notionalMinorUnits } from "./international-money.js";
import { assertSafeInt, BPS_DENOMINATOR, ceilBps } from "./money.js";
import type { AccountPolicy, FillInput, FillOutcome, OrderCheckInput, OrderCheckResult, OrderRejectCode } from "./policy.js";
import type { IntlRuleMarket, RuleSet, TradableInstrument } from "./rule-set.js";
import { isOnTick, tickSizeAt } from "./tick-size.js";

const ALLOWED_KINDS = new Set<TradableInstrument["kind"]>(["stock", "etf"]);

/** Reference price (latest close) plus the TSE ceiling/floor when the market has daily limits (D9). */
export interface IntlMarketLimits {
  readonly ref: number;
  readonly ceiling?: number;
  readonly floor?: number;
}

export type IntlMarketRuleSet = Pick<RuleSet, "intl">;
export type IntlMarketOrderCheckInput = OrderCheckInput<IntlMarketLimits, IntlMarketRuleSet>;
export type IntlMarketFillInput = FillInput<IntlFeeRuleParams>;
export type IntlMarketPolicy = AccountPolicy<IntlFeeRuleParams, IntlMarketLimits, IntlMarketRuleSet>;

interface MarketContext {
  readonly market: IntlRuleMarket;
  /** instruments.ftt: Paris buys pay the French FTT when the fee scope is `ftt_flagged` (E3). */
  readonly ftt: boolean;
  readonly divisor: number;
  readonly exchanges: ReadonlySet<string>;
}

function reject(code: OrderRejectCode, detail: string): OrderCheckResult {
  return { ok: false, code, detail };
}

/** Buy tax applies to every LSE buy (stamp duty) and to flagged Paris buys (FTT); never to sells. */
function buyTaxBps(fees: IntlFeeRuleParams, ftt: boolean): number {
  const applies = fees.buyTaxScope === "all" || (fees.buyTaxScope === "ftt_flagged" && ftt);
  return applies ? fees.buyTaxBps : 0;
}

interface BuyCharges {
  readonly cost: number;
  readonly fee: number;
  readonly tax: number;
}

function buyCharges(context: MarketContext, input: { quantity: number; price: number; fees: IntlFeeRuleParams }): BuyCharges {
  const cost = notionalMinorUnits({ quantity: input.quantity, price: input.price, divisor: context.divisor, rounding: "up" });
  return {
    cost,
    fee: ceilBps(cost, input.fees.buyFeeBps),
    tax: ceilBps(cost, buyTaxBps(input.fees, context.ftt)),
  };
}

/**
 * Hold = lots × (cost + fee + tax of one lot at the hold price). Rounding per lot makes the hold an
 * upper bound for any split into partial fills (ceil is subadditive), as the US policy does.
 */
function estimateBuyHold(
  context: MarketContext,
  input: { quantity: number; price: number; lotSize: number; fees: IntlFeeRuleParams },
): number {
  const perLot = buyCharges(context, { quantity: input.lotSize, price: input.price, fees: input.fees });
  const lots = input.quantity / input.lotSize;
  return assertSafeInt(lots * (perLot.cost + perLot.fee + perLot.tax), "intlBuyHoldTotal");
}

function checkInstrumentAndPhase(context: MarketContext, input: IntlMarketOrderCheckInput): OrderCheckResult | null {
  const { instrument, phase, draft } = input;
  if (!ALLOWED_KINDS.has(instrument.kind) || instrument.status !== "listed" || !context.exchanges.has(instrument.exchange)) {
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

function checkTick(price: number, input: IntlMarketOrderCheckInput, market: IntlRuleMarket): OrderCheckResult | null {
  const { tickSizes } = input.rules.intl[market].rules;
  if (isOnTick(price, tickSizes)) return null;
  const tick = tickSizeAt(price, tickSizes);
  const down = price - (price % tick);
  return reject(
    "ORDER_PRICE_TICK_INVALID",
    `Price ${String(price)} is not on the ${String(tick)} tick; use ${String(down)} or ${String(down + tick)}.`,
  );
}

/** TSE: a band is required and an LO outside it is rejected (D9). Markets without limits pass. */
function checkBand(price: number | null, input: IntlMarketOrderCheckInput, market: IntlRuleMarket): OrderCheckResult | null {
  if (input.rules.intl[market].rules.priceLimits === null) return null;
  const { ceiling, floor } = input.limits;
  if (ceiling === undefined || floor === undefined) {
    return reject("ORDER_PRICE_LIMITS_UNAVAILABLE", `No previous close for ${input.instrument.symbol}; ceiling and floor are unknown.`);
  }
  if (price !== null && (price > ceiling || price < floor)) {
    return reject(
      "ORDER_PRICE_OUT_OF_BAND",
      `Price ${String(price)} is outside the daily band ${String(floor)}–${String(ceiling)}.`,
    );
  }
  return null;
}

function checkLotAndPrice(context: MarketContext, input: IntlMarketOrderCheckInput): OrderCheckResult | null {
  const { draft, limits } = input;
  const { lotSize } = input.rules.intl[context.market].rules;
  if (!Number.isSafeInteger(draft.quantity) || draft.quantity <= 0 || draft.quantity % lotSize !== 0) {
    return reject(
      "ORDER_QUANTITY_LOT_INVALID",
      `Quantity ${String(draft.quantity)} must be a multiple of lot size ${String(lotSize)}.`,
    );
  }
  if (draft.type === "MKT") {
    if (!Number.isSafeInteger(limits.ref) || limits.ref <= 0) {
      return reject("ORDER_PRICE_OUT_OF_BAND", `Reference price ${String(limits.ref)} is not a tradable price.`);
    }
    return checkBand(null, input, context.market);
  }
  const price = draft.limitPrice;
  if (price === null || !Number.isSafeInteger(price) || price <= 0) {
    return reject("ORDER_PRICE_TICK_INVALID", "Limit price is required for LO orders.");
  }
  return checkTick(price, input, context.market) ?? checkBand(price, input, context.market);
}

/** LO holds at its limit; a TSE MKT buy holds at the ceiling (D9); EU MKT at ref + mktHoldBps. */
function holdPriceFor(context: MarketContext, input: IntlMarketOrderCheckInput): number {
  const { draft, limits } = input;
  if (draft.type === "LO") return draft.limitPrice!;
  if (limits.ceiling !== undefined && input.rules.intl[context.market].rules.priceLimits !== null) {
    return limits.ceiling;
  }
  return ceilBps(limits.ref, BPS_DENOMINATOR + input.rules.intl[context.market].rules.mktHoldBps);
}

/** EU LOs have no band, so a hold past 2^53 minor units is an unaffordable order, not a server error. */
function buyHoldOrNull(context: MarketContext, input: IntlMarketOrderCheckInput): { holdPrice: number; holdCash: number } | null {
  const { rules, fees } = input.rules.intl[context.market];
  try {
    const holdPrice = holdPriceFor(context, input);
    const holdCash = estimateBuyHold(context, { quantity: input.draft.quantity, price: holdPrice, lotSize: rules.lotSize, fees });
    return { holdPrice, holdCash };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function checkBuyCash(context: MarketContext, input: IntlMarketOrderCheckInput): OrderCheckResult {
  const { draft, limits, balances } = input;
  const hold = buyHoldOrNull(context, input);
  if (hold === null) {
    return reject(
      "ORDER_CASH_INSUFFICIENT",
      `Order value ${String(draft.quantity)} × ${String(draft.limitPrice ?? limits.ref)} exceeds the largest supported amount.`,
    );
  }
  if (hold.holdCash > balances.cashAvailable) {
    return reject(
      "ORDER_CASH_INSUFFICIENT",
      `Required cash ${String(hold.holdCash)} exceeds available ${String(balances.cashAvailable)}.`,
    );
  }
  return { ok: true, holdPrice: hold.holdPrice, holdCash: hold.holdCash };
}

function checkOrder(context: MarketContext, input: IntlMarketOrderCheckInput): OrderCheckResult {
  const early = checkInstrumentAndPhase(context, input) ?? checkLotAndPrice(context, input);
  if (early !== null) return early;
  const { draft, balances } = input;
  if (draft.side === "buy") return checkBuyCash(context, input);
  if (draft.quantity > balances.positionAvailable) {
    return reject(
      "ORDER_POSITION_INSUFFICIENT",
      `Available shares ${String(balances.positionAvailable)} is less than ${String(draft.quantity)}.`,
    );
  }
  return { ok: true, holdPrice: null, holdCash: 0 };
}

function fillBuy(context: MarketContext, input: IntlMarketFillInput, cashUnit: WalletCurrency): FillOutcome {
  const { fill, order, fees, lotSize } = input;
  if (order.holdPrice === null || fill.price > order.holdPrice) {
    throw new FillAboveHoldPriceError({ price: fill.price, holdPrice: order.holdPrice });
  }
  const charges = buyCharges(context, { quantity: fill.quantity, price: fill.price, fees });
  const completesOrder = order.filledQuantity + fill.quantity === order.quantity;
  const perFillBound = estimateBuyHold(context, { quantity: fill.quantity, price: order.holdPrice, lotSize, fees });
  const cashReleased = completesOrder ? order.heldCashRemaining : Math.min(order.heldCashRemaining, perFillBound);
  return buyFillPostings(input, cashUnit, { ...charges, cashReleased });
}

function fillSell(context: MarketContext, input: IntlMarketFillInput, cashUnit: WalletCurrency): FillOutcome {
  const { fill, fees } = input;
  const cost = notionalMinorUnits({ quantity: fill.quantity, price: fill.price, divisor: context.divisor, rounding: "down" });
  return sellFillPostings(input, cashUnit, { cost, fee: ceilBps(cost, fees.sellFeeBps), tax: 0 });
}

/**
 * Account policy for one symbol of an EU or TSE market (D3, D7–D9, E3); the US keeps
 * `internationalPolicyFor`. The symbol decides the wallet: some LSE lines trade in USD or EUR.
 */
export function intlMarketPolicyFor(input: {
  readonly market: IntlRuleMarket;
  readonly symbol: string;
  readonly ftt?: boolean;
}): IntlMarketPolicy {
  const { currency, priceDivisor } = quoteUnitsOf(input.symbol);
  const context: MarketContext = {
    market: input.market,
    ftt: input.ftt ?? false,
    divisor: priceDivisor,
    exchanges: new Set(INTERNATIONAL_MARKETS[input.market].exchanges),
  };
  return {
    kind: "international",
    cashUnit: currency,
    allowsInstrument: (kind) => ALLOWED_KINDS.has(kind),
    checkOrder: (check) => checkOrder(context, check),
    holdPostings: (hold) => holdPostings(hold, currency),
    fillPostings: (fill) => (fill.side === "buy" ? fillBuy(context, fill, currency) : fillSell(context, fill, currency)),
    releasePostings: (release) => releasePostings(release, currency),
    settlementPostings,
  };
}
