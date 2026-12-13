import { buyFillPostings, holdPostings, releasePostings, sellFillPostings, settlementPostings } from "./equity-postings.js";
import { estimateBuyHold, sellTax, tradeFee } from "./fees.js";
import { VN_CASH_UNIT } from "./ledger.js";
import { assertSafeInt } from "./money.js";
import type {
  AccountPolicy,
  FillInput,
  FillOutcome,
  OrderCheckInput,
  OrderCheckResult,
  OrderRejectCode,
} from "./policy.js";
import { isWithinLimits } from "./price-limits.js";
import { instrumentRules, type TradableInstrument } from "./rule-set.js";
import { phaseRejection } from "./session.js";
import { isOnTick, tickSizeAt } from "./tick-size.js";

/** A buy fill priced above the order's hold price would debit more cash than BR-37 reserved. */
export class FillAboveHoldPriceError extends Error {
  constructor(input: { readonly price: number; readonly holdPrice: number | null }) {
    super(
      `Buy fill price ${String(input.price)} exceeds the order hold price ${String(input.holdPrice)}; ` +
        "the fill was not posted. Check the bar and the day's price limits.",
    );
    this.name = "FillAboveHoldPriceError";
  }
}

const BASE_ALLOWED_KINDS = new Set<TradableInstrument["kind"]>(["stock", "etf", "cw"]);
const BASE_ALLOWED_EXCHANGES = new Set<TradableInstrument["exchange"]>(["HOSE", "HNX", "UPCOM"]);

function reject(code: OrderRejectCode, detail: string): OrderCheckResult {
  return { ok: false, code, detail };
}

function checkInstrumentAndPhase(input: OrderCheckInput): OrderCheckResult | null {
  const { instrument, phase, draft } = input;
  if (
    !BASE_ALLOWED_KINDS.has(instrument.kind) ||
    !BASE_ALLOWED_EXCHANGES.has(instrument.exchange) ||
    instrument.status !== "listed"
  ) {
    return reject("ORDER_INSTRUMENT_NOT_TRADABLE", `Instrument ${instrument.symbol} is not tradable.`);
  }
  const phaseError = phaseRejection(phase, draft.type);
  if (phaseError !== null) {
    return reject(phaseError, `Order type ${draft.type} is not allowed in phase ${phase}.`);
  }
  return null;
}

function checkPriceAndLot(input: OrderCheckInput, lotSize: number): OrderCheckResult | null {
  const { draft, instrument, limits, rules } = input;
  if (draft.quantity <= 0 || draft.quantity % lotSize !== 0) {
    return reject("ORDER_QUANTITY_LOT_INVALID", `Quantity ${String(draft.quantity)} must be a multiple of lot size ${String(lotSize)}.`);
  }
  if (draft.type !== "LO") return null;
  const price = draft.limitPrice;
  if (price === null) {
    return reject("ORDER_PRICE_TICK_INVALID", "Limit price is required for LO orders.");
  }
  const { tickTable } = instrumentRules(instrument, rules);
  if (!isOnTick(price, tickTable)) {
    const tick = tickSizeAt(price, tickTable);
    const down = price - (price % tick);
    return reject("ORDER_PRICE_TICK_INVALID", `Price ${String(price)} is not on the ${String(tick)} VND tick; use ${String(down)} or ${String(down + tick)}.`);
  }
  if (!isWithinLimits(price, limits)) {
    return reject("ORDER_PRICE_OUT_OF_BAND", `Price ${String(price)} must be between ${String(limits.floor)} and ${String(limits.ceil)}.`);
  }
  return null;
}

function checkOrder(input: OrderCheckInput): OrderCheckResult {
  const early = checkInstrumentAndPhase(input);
  if (early !== null) return early;

  const { lotSize } = instrumentRules(input.instrument, input.rules);
  const priceOrLotError = checkPriceAndLot(input, lotSize);
  if (priceOrLotError !== null) return priceOrLotError;

  const { draft, limits, rules, balances } = input;
  if (draft.side === "sell") {
    if (draft.quantity > balances.positionAvailable) {
      return reject("ORDER_POSITION_INSUFFICIENT", `Available shares ${String(balances.positionAvailable)} is less than ${String(draft.quantity)}.`);
    }
    return { ok: true, holdPrice: null, holdCash: 0 };
  }
  const holdPrice = draft.type === "LO" ? draft.limitPrice! : limits.ceil;
  const holdCash = estimateBuyHold({ quantity: draft.quantity, price: holdPrice, lotSize, fees: rules.fees });
  if (holdCash > balances.cashAvailable) {
    return reject("ORDER_CASH_INSUFFICIENT", `Required cash ${String(holdCash)} exceeds available ${String(balances.cashAvailable)}.`);
  }
  return { ok: true, holdPrice, holdCash };
}

function fillBuyPostings(input: FillInput): FillOutcome {
  const { fill, order, fees, lotSize } = input;
  if (order.holdPrice === null || fill.price > order.holdPrice) {
    throw new FillAboveHoldPriceError({ price: fill.price, holdPrice: order.holdPrice });
  }
  const cost = assertSafeInt(fill.quantity * fill.price, "fillBuyCost");
  const fee = tradeFee(cost, fees);
  const completesOrder = order.filledQuantity + fill.quantity === order.quantity;
  const perFillBound = estimateBuyHold({ quantity: fill.quantity, price: order.holdPrice, lotSize, fees });
  const cashReleased = completesOrder ? order.heldCashRemaining : Math.min(order.heldCashRemaining, perFillBound);
  return buyFillPostings(input, basePolicy.cashUnit, { cost, fee, cashReleased });
}

function fillSellPostings(input: FillInput): FillOutcome {
  const { fill, fees } = input;
  const cost = assertSafeInt(fill.quantity * fill.price, "fillSellCost");
  const fee = tradeFee(cost, fees);
  const tax = sellTax(cost, fees);
  return sellFillPostings(input, basePolicy.cashUnit, { cost, fee, tax });
}

export const basePolicy: AccountPolicy = {
  kind: "base",
  cashUnit: VN_CASH_UNIT,
  allowsInstrument: (kind) => BASE_ALLOWED_KINDS.has(kind),
  checkOrder,
  holdPostings: (input) => holdPostings(input, basePolicy.cashUnit),
  fillPostings: (input) => (input.side === "buy" ? fillBuyPostings(input) : fillSellPostings(input)),
  releasePostings: (input) => releasePostings(input, basePolicy.cashUnit),
  settlementPostings,
};
