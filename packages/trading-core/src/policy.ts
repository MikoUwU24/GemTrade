import type { AccountKind, Currency, FeeRuleParams, OrderSide, OrderType, SessionPhase } from "@gemtrade/contracts";

import type { PostingDraft } from "./ledger.js";
import type { PriceLimits } from "./price-limits.js";
import type { RuleSet, TradableInstrument } from "./rule-set.js";
import type { PendingLot } from "./settlement.js";

export type OrderRejectCode =
  | "ORDER_SESSION_CLOSED"
  | "ORDER_TYPE_PHASE_MISMATCH"
  | "ORDER_PRICE_TICK_INVALID"
  | "ORDER_PRICE_OUT_OF_BAND"
  | "ORDER_PRICE_LIMITS_UNAVAILABLE"
  | "ORDER_QUANTITY_LOT_INVALID"
  | "ORDER_CASH_INSUFFICIENT"
  | "ORDER_POSITION_INSUFFICIENT"
  | "ORDER_INSTRUMENT_NOT_TRADABLE";

export interface OrderDraft {
  readonly side: OrderSide;
  readonly type: OrderType;
  readonly quantity: number;
  readonly limitPrice: number | null;
}

export interface OrderCheckInput<TLimits = PriceLimits, TRules = RuleSet> {
  readonly draft: OrderDraft;
  readonly instrument: TradableInstrument;
  readonly phase: SessionPhase;
  readonly limits: TLimits;
  readonly rules: TRules;
  readonly balances: {
    readonly cashAvailable: number;
    readonly positionAvailable: number;
  };
}

export type OrderCheckResult =
  | { readonly ok: true; readonly holdPrice: number | null; readonly holdCash: number }
  | { readonly ok: false; readonly code: OrderRejectCode; readonly detail: string };

export interface HoldInput {
  readonly accountId: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly quantity: number;
  readonly holdCash: number;
}

export interface FillInput<TFees = FeeRuleParams> {
  readonly accountId: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly fill: { readonly quantity: number; readonly price: number };
  readonly order: {
    readonly quantity: number;
    readonly filledQuantity: number;
    readonly holdPrice: number | null;
    readonly heldCashRemaining: number;
  };
  readonly fees: TFees;
  readonly lotSize: number;
  readonly availableOn: string;
}

export interface FillOutcome {
  readonly postings: readonly PostingDraft[];
  readonly fee: number;
  readonly tax: number;
  readonly cashReleased: number;
}

export interface ReleaseInput {
  readonly accountId: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly unfilledQuantity: number;
  readonly heldCashRemaining: number;
}

export interface SettlementInput {
  readonly accountId: string;
  readonly dueLots: readonly PendingLot[];
}

export interface AccountPolicy<TFees = FeeRuleParams, TLimits = PriceLimits, TRules = RuleSet> {
  readonly kind: AccountKind;
  readonly cashUnit: Currency;
  allowsInstrument(kind: TradableInstrument["kind"]): boolean;
  checkOrder(input: OrderCheckInput<TLimits, TRules>): OrderCheckResult;
  holdPostings(input: HoldInput): readonly PostingDraft[];
  fillPostings(input: FillInput<TFees>): FillOutcome;
  releasePostings(input: ReleaseInput): readonly PostingDraft[];
  settlementPostings(input: SettlementInput): readonly PostingDraft[];
}
