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

export interface SplitLot {
  readonly availableOn: string;
  readonly quantity: number;
}

export interface SplitHolding {
  readonly available: number;
  readonly pendingLots: readonly SplitLot[];
}

export interface SplitRatio {
  readonly ratioNumerator: number;
  readonly ratioDenominator: number;
}

export interface SplitSharesOutcome extends SplitHolding {
  readonly wholeShares: number;
  /** Fractional shares paid in cash, in minor units of the paying currency. */
  readonly fractionalCash: number;
}

function scaleDown(quantity: number, ratio: SplitRatio): number {
  return Math.floor(assertSafeInt(quantity * ratio.ratioNumerator, "splitScale") / ratio.ratioDenominator);
}

/**
 * Scale a holding by `numerator:denominator`. Each bucket is floored; the whole-share rounding
 * remainder lands in the available bucket so total whole shares equal floor(total * n / d).
 * The fractional share is paid in cash at `previousClose`, rounded half-up.
 */
export function splitSharesOutcome(
  input: SplitHolding & SplitRatio & { readonly previousClose: number | null },
): SplitSharesOutcome {
  const totalQuantity =
    input.available + input.pendingLots.reduce((sum, lot) => sum + lot.quantity, 0);
  const scaledTotal = assertSafeInt(totalQuantity * input.ratioNumerator, "splitScaleTotal");
  const wholeShares = Math.floor(scaledTotal / input.ratioDenominator);
  const fractionNumerator = scaledTotal % input.ratioDenominator;

  const pendingLots = input.pendingLots.map((lot) => ({
    availableOn: lot.availableOn,
    quantity: scaleDown(lot.quantity, input),
  }));
  const scaledPending = pendingLots.reduce((sum, lot) => sum + lot.quantity, 0);
  const available = wholeShares - scaledPending;

  if (fractionNumerator === 0) {
    return { available, pendingLots, wholeShares, fractionalCash: 0 };
  }
  if (input.previousClose === null) {
    throw new Error("A split leaves a fractional share but there is no previous close to pay it at");
  }
  const doubled = assertSafeInt(HALF_DIVISOR * fractionNumerator * input.previousClose, "splitFractionalCash");
  const fractionalCash = Math.floor((doubled + input.ratioDenominator) / (HALF_DIVISOR * input.ratioDenominator));
  return { available, pendingLots, wholeShares, fractionalCash };
}

/** Per-share cost scales by d/n, so total cost basis is preserved apart from half-up rounding. */
export function averageCostAfterSplit(input: SplitRatio & { readonly averageCost: number }): number {
  const scaled = assertSafeInt(input.averageCost * input.ratioDenominator, "averageCostAfterSplit");
  return Math.floor((scaled + Math.floor(input.ratioNumerator / HALF_DIVISOR)) / input.ratioNumerator);
}

/** Balanced postings that rescale a holding's buckets and pay the fractional share in cash. */
export function splitPostings(
  input: SplitHolding &
    SplitRatio & {
      readonly accountId: string;
      readonly symbol: string;
      readonly previousClose: number | null;
      readonly cashUnit: Currency;
    },
): readonly PostingDraft[] {
  const outcome = splitSharesOutcome(input);
  const shareDeltas = [
    { bucket: "sec.available" as const, availableOn: null, delta: outcome.available - input.available },
    ...outcome.pendingLots.map((lot, index) => ({
      bucket: "sec.pending" as const,
      availableOn: lot.availableOn,
      delta: lot.quantity - input.pendingLots[index]!.quantity,
    })),
  ];
  const sharePostings = shareDeltas.flatMap(({ bucket, availableOn, delta }) => [
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.corporate" as const, unit: input.symbol, amount: -delta, availableOn: null },
    { accountId: input.accountId, bucket, unit: input.symbol, amount: delta, availableOn },
  ]);
  return nonZeroPostings([
    ...sharePostings,
    ...cashDividendPostings({ accountId: input.accountId, amount: outcome.fractionalCash, cashUnit: input.cashUnit }),
  ]);
}
