import type { Currency } from "@gemtrade/contracts";

export const SYSTEM_ACCOUNT_ID = "00000000-0000-0000-0000-000000000000";
export const VN_CASH_UNIT = "VND";
/** @deprecated Kept for the original VN test fixtures. Use the account policy's cashUnit. */
export { VN_CASH_UNIT as CASH_UNIT };

export const USER_BUCKETS = [
  "cash.available",
  "cash.held",
  "sec.available",
  "sec.held",
  "sec.pending",
  "fut.cash",
  "fut.position",
] as const;

export const SYSTEM_BUCKETS = [
  "sys.capital",
  "sys.market",
  "sys.fees",
  "sys.tax",
  "sys.mtm",
  "sys.corporate",
] as const;

export type UserBucket = (typeof USER_BUCKETS)[number];
export type SystemBucket = (typeof SYSTEM_BUCKETS)[number];
export type Bucket = UserBucket | SystemBucket;

export interface PostingDraft {
  readonly accountId: string;
  readonly bucket: Bucket;
  readonly unit: string;
  readonly amount: number;
  readonly availableOn: string | null;
}

const MIN_POSTINGS_PER_JOURNAL = 2;
const BALANCED_TOTAL = 0n;

export function isBalanced(postings: readonly PostingDraft[]): boolean {
  if (postings.length < MIN_POSTINGS_PER_JOURNAL) {
    return false;
  }
  const totals = new Map<string, bigint>();
  for (const posting of postings) {
    if (posting.amount === 0 || !Number.isSafeInteger(posting.amount)) {
      return false;
    }
    totals.set(posting.unit, (totals.get(posting.unit) ?? BALANCED_TOTAL) + BigInt(posting.amount));
  }
  for (const total of totals.values()) {
    if (total !== BALANCED_TOTAL) {
      return false;
    }
  }
  return true;
}

export function nonZeroPostings(postings: readonly PostingDraft[]): readonly PostingDraft[] {
  return postings.filter((posting) => posting.amount !== 0);
}

interface OpeningInput {
  readonly accountId: string;
  readonly initialCash: number;
  readonly cashUnit?: Currency;
}

function openingEntries(input: OpeningInput, bucket: "cash.available" | "fut.cash"): readonly PostingDraft[] {
  const unit = input.cashUnit ?? VN_CASH_UNIT;
  return nonZeroPostings([
    {
      accountId: SYSTEM_ACCOUNT_ID,
      bucket: "sys.capital",
      unit,
      amount: -input.initialCash,
      availableOn: null,
    },
    {
      accountId: input.accountId,
      bucket,
      unit,
      amount: input.initialCash,
      availableOn: null,
    },
  ]);
}

export function openingPostings(input: OpeningInput): readonly PostingDraft[] {
  return openingEntries(input, "cash.available");
}

export function derivativesOpeningPostings(input: OpeningInput): readonly PostingDraft[] {
  return openingEntries(input, "fut.cash");
}
