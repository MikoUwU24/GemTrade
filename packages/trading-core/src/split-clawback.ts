import type { Currency } from "@gemtrade/contracts";

import { nonZeroPostings, type PostingDraft, SYSTEM_ACCOUNT_ID } from "./ledger.js";
import { assertSafeInt } from "./money.js";

export interface SplitClawback {
  /** Value of the shares the holder sold but no longer had after the reverse split. */
  readonly owed: number;
  /** Part of `owed` taken from the wallet. */
  readonly debited: number;
  /** Part of `owed` the wallet could not cover; the wallet never goes negative. */
  readonly uncovered: number;
}

/**
 * BR-194 reverse-split shortfall. The job applies a split after the ex-date session, so a holder can
 * have sold entitled shares at post-split prices; the shares it cannot debit (`shortfall`, negative)
 * are taken back in cash at the ex-date close, up to the wallet's available balance.
 */
export function splitClawback(input: {
  readonly shortfall: number;
  readonly exDateClose: number;
  readonly cashAvailable: number;
}): SplitClawback {
  const missingShares = Math.max(0, -input.shortfall);
  const owed = assertSafeInt(missingShares * input.exDateClose, "splitClawback");
  const debited = Math.min(owed, Math.max(0, input.cashAvailable));
  return { owed, debited, uncovered: owed - debited };
}

/** Balanced postings that move the clawed-back cash from the holder to the corporate-action account. */
export function splitClawbackPostings(input: {
  readonly accountId: string;
  readonly amount: number;
  readonly cashUnit: Currency;
}): readonly PostingDraft[] {
  return nonZeroPostings([
    { accountId: input.accountId, bucket: "cash.available", unit: input.cashUnit, amount: -input.amount, availableOn: null },
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.corporate", unit: input.cashUnit, amount: input.amount, availableOn: null },
  ]);
}
