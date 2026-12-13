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
