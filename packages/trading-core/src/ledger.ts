export const SYSTEM_ACCOUNT_ID = "00000000-0000-0000-0000-000000000000";
export const CASH_UNIT = "VND";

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

export function isBalanced(postings: readonly PostingDraft[]): boolean {
  if (postings.length < MIN_POSTINGS_PER_JOURNAL) {
    return false;
  }
  const totals = new Map<string, number>();
  for (const posting of postings) {
    if (posting.amount === 0 || !Number.isSafeInteger(posting.amount)) {
      return false;
    }
    totals.set(posting.unit, (totals.get(posting.unit) ?? 0) + posting.amount);
  }
  for (const total of totals.values()) {
    if (total !== 0) {
      return false;
    }
  }
  return true;
}

export function nonZeroPostings(postings: readonly PostingDraft[]): readonly PostingDraft[] {
  return postings.filter((posting) => posting.amount !== 0);
}

export function openingPostings(input: {
  readonly accountId: string;
  readonly initialCash: number;
}): readonly PostingDraft[] {
  return nonZeroPostings([
    {
      accountId: SYSTEM_ACCOUNT_ID,
      bucket: "sys.capital",
      unit: CASH_UNIT,
      amount: -input.initialCash,
      availableOn: null,
    },
    {
      accountId: input.accountId,
      bucket: "cash.available",
      unit: CASH_UNIT,
      amount: input.initialCash,
      availableOn: null,
    },
  ]);
}

export function derivativesOpeningPostings(input: {
  readonly accountId: string;
  readonly initialCash: number;
}): readonly PostingDraft[] {
  return nonZeroPostings([
    {
      accountId: SYSTEM_ACCOUNT_ID,
      bucket: "sys.capital",
      unit: CASH_UNIT,
      amount: -input.initialCash,
      availableOn: null,
    },
    {
      accountId: input.accountId,
      bucket: "fut.cash",
      unit: CASH_UNIT,
      amount: input.initialCash,
      availableOn: null,
    },
  ]);
}
