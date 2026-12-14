import type { Currency } from "@gemtrade/contracts";

import { nextAverageCost } from "./average-cost.js";
import { nonZeroPostings, type PostingDraft, SYSTEM_ACCOUNT_ID, VN_CASH_UNIT } from "./ledger.js";
import { assertSafeInt } from "./money.js";

/** Gross dividend in the minor unit of the paying currency. */
export function cashDividendAmount(input: {
  readonly quantity: number;
  readonly cashPerShare: number;
}): number {
  if (input.quantity <= 0 || input.cashPerShare <= 0) {
    return 0;
  }
  return assertSafeInt(input.quantity * input.cashPerShare, "cashDividendAmount");
}

/** Compute new shares from a stock dividend or bonus issue, floored to whole shares. */
export function stockDividendShares(input: {
  readonly quantity: number;
  readonly ratioNumerator: number;
  readonly ratioDenominator: number;
}): number {
  if (input.quantity <= 0 || input.ratioNumerator <= 0 || input.ratioDenominator <= 0) {
    return 0;
  }
  const product = assertSafeInt(input.quantity * input.ratioNumerator, "stockDividendShares");
  return Math.floor(product / input.ratioDenominator);
}

/** Re-base average cost after stock dividend shares arrive so total cost basis is unchanged. */
export function averageCostAfterStockDividend(input: {
  readonly quantity: number;
  readonly averageCost: number;
  readonly newShares: number;
}): number {
  if (input.quantity + input.newShares === 0) {
    return input.averageCost;
  }
  return nextAverageCost({
    previousQuantity: input.quantity,
    previousAverage: input.averageCost,
    quantity: input.newShares,
    cost: 0,
    fee: 0,
  });
}

/** Balanced ledger postings for a cash dividend payment. */
export function cashDividendPostings(input: {
  readonly accountId: string;
  readonly amount: number;
  readonly cashUnit?: Currency;
}): readonly PostingDraft[] {
  if (input.amount <= 0) {
    return [];
  }
  const unit = input.cashUnit ?? VN_CASH_UNIT;
  return nonZeroPostings([
    {
      accountId: SYSTEM_ACCOUNT_ID,
      bucket: "sys.corporate",
      unit,
      amount: -input.amount,
      availableOn: null,
    },
    {
      accountId: input.accountId,
      bucket: "cash.available",
      unit,
      amount: input.amount,
      availableOn: null,
    },
  ]);
}

/** Balanced ledger postings for a stock dividend or bonus issue into locked sec.pending. */
export function stockDividendPostings(input: {
  readonly accountId: string;
  readonly symbol: string;
  readonly shares: number;
  readonly availableOn: string;
}): readonly PostingDraft[] {
  if (input.shares <= 0) {
    return [];
  }
  return nonZeroPostings([
    {
      accountId: SYSTEM_ACCOUNT_ID,
      bucket: "sys.corporate",
      unit: input.symbol,
      amount: -input.shares,
      availableOn: null,
    },
    {
      accountId: input.accountId,
      bucket: "sec.pending",
      unit: input.symbol,
      amount: input.shares,
      availableOn: input.availableOn,
    },
  ]);
}

const HALF_DIVISOR = 2;

export interface SplitRatio {
  readonly ratioNumerator: number;
  readonly ratioDenominator: number;
}

export interface SplitOutcome {
  /** Signed whole-share change actually applied to the available bucket. */
  readonly appliedDelta: number;
  /** Reverse-split shares that could not be debited because they were no longer available. */
  readonly shortfall: number;
  /** Fractional share of the entitled quantity, paid in minor units of the paying currency. */
  readonly fractionalCash: number;
}

/**
 * Split outcome for the quantity held at the end of the session before the ex-date (`entitled`).
 * The holder gets floor(entitled * n / d) - entitled whole shares; the fraction is paid in cash at
 * `previousClose`, rounded half-up. A reverse split debits at most what is still available.
 */
export function splitOutcome(
  input: SplitRatio & {
    readonly entitled: number;
    readonly available: number;
    readonly previousClose: number | null;
  },
): SplitOutcome {
  const scaled = assertSafeInt(input.entitled * input.ratioNumerator, "splitScale");
  const delta = Math.floor(scaled / input.ratioDenominator) - input.entitled;
  const appliedDelta = delta >= 0 ? delta : -Math.min(-delta, input.available);
  const fractionNumerator = scaled % input.ratioDenominator;
  if (fractionNumerator === 0) {
    return { appliedDelta, shortfall: delta - appliedDelta, fractionalCash: 0 };
  }
  if (input.previousClose === null) {
    throw new Error("A split leaves a fractional share but there is no previous close to pay it at");
  }
  const doubled = assertSafeInt(HALF_DIVISOR * fractionNumerator * input.previousClose, "splitFractionalCash");
  const fractionalCash = Math.floor((doubled + input.ratioDenominator) / (HALF_DIVISOR * input.ratioDenominator));
  return { appliedDelta, shortfall: delta - appliedDelta, fractionalCash };
}

/**
 * Per-share cost divides by the ratio; the cashed-out fraction is a sale and takes its share of
 * cost basis with it: fractionCost = half-up(averageCost * remainder / numerator), where
 * remainder / denominator is the fractional share. New average = half-up(remaining cost / quantity after).
 */
export function averageCostAfterSplit(
  input: SplitRatio & {
    readonly averageCost: number;
    readonly quantityBefore: number;
    readonly entitled: number;
    readonly quantityAfter: number;
  },
): number {
  if (input.quantityAfter <= 0) {
    return input.averageCost;
  }
  const remainder = (input.entitled * input.ratioNumerator) % input.ratioDenominator;
  const fractionCost = Math.floor(
    (assertSafeInt(HALF_DIVISOR * input.averageCost * remainder, "splitFractionCost") + input.ratioNumerator) /
      (HALF_DIVISOR * input.ratioNumerator),
  );
  const remainingCost = assertSafeInt(input.averageCost * input.quantityBefore, "averageCostAfterSplit") - fractionCost;
  return Math.floor((remainingCost + Math.floor(input.quantityAfter / HALF_DIVISOR)) / input.quantityAfter);
}

/** Balanced postings that credit or debit the split delta in sec.available and pay the fraction in cash. */
export function splitPostings(
  input: SplitRatio & {
    readonly accountId: string;
    readonly symbol: string;
    readonly entitled: number;
    readonly available: number;
    readonly previousClose: number | null;
    readonly cashUnit: Currency;
  },
): readonly PostingDraft[] {
  const outcome = splitOutcome(input);
  return nonZeroPostings([
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.corporate", unit: input.symbol, amount: -outcome.appliedDelta, availableOn: null },
    { accountId: input.accountId, bucket: "sec.available", unit: input.symbol, amount: outcome.appliedDelta, availableOn: null },
    ...cashDividendPostings({ accountId: input.accountId, amount: outcome.fractionalCash, cashUnit: input.cashUnit }),
  ]);
}
