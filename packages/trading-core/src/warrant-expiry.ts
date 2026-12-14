import type { Currency } from "@gemtrade/contracts";

import { nonZeroPostings, type PostingDraft, SYSTEM_ACCOUNT_ID, VN_CASH_UNIT } from "./ledger.js";
import { assertSafeInt } from "./money.js";
import type { PendingLot } from "./settlement.js";

export const WARRANT_SETTLEMENT_SESSIONS = 5;
export const CONVERSION_RATIO_SCALE = 10_000;

const RATIO_DECIMAL_DIGITS = 4;
const HALF_DIVISOR = 2;
const RATIO_PATTERN = /^\d+(?:\.\d+)?$/;

export interface WarrantHoldings {
  readonly available: number;
  readonly held: number;
  readonly pendingLots: readonly PendingLot[];
}

/** Parse Postgres numeric(12,4) text into an integer scaled by 10^4 without floats. */
export function parseConversionRatio(raw: string): number {
  const trimmed = raw.trim();
  if (!RATIO_PATTERN.test(trimmed)) {
    throw new RangeError(`Invalid conversion ratio: ${raw}`);
  }
  const [wholePart = "0", fracPart = ""] = trimmed.split(".");
  if (fracPart.length > RATIO_DECIMAL_DIGITS) {
    throw new RangeError(`Conversion ratio has more than 4 decimals: ${raw}`);
  }
  const scaled = Number(`${wholePart}${fracPart.padEnd(RATIO_DECIMAL_DIGITS, "0")}`);
  if (!Number.isSafeInteger(scaled) || scaled <= 0) {
    throw new RangeError(`Conversion ratio must be positive: ${raw}`);
  }
  return scaled;
}

/** Round-half-up mean of the 5 underlying closes strictly before maturity_date. */
export function warrantSettlementPrice(closes: readonly number[]): number {
  if (closes.length !== WARRANT_SETTLEMENT_SESSIONS) {
    throw new RangeError(
      `Expected ${String(WARRANT_SETTLEMENT_SESSIONS)} closes, got ${String(closes.length)}`,
    );
  }
  let sum = 0;
  for (const close of closes) {
    sum = assertSafeInt(sum + assertSafeInt(close, "close"), "warrantSettlementSum");
  }
  return Math.floor(
    (sum + Math.floor(WARRANT_SETTLEMENT_SESSIONS / HALF_DIVISOR)) / WARRANT_SETTLEMENT_SESSIONS,
  );
}

/** Compute gross CW cash payout floored to the paying currency's minor unit. */
export function warrantPayout(input: {
  readonly settlementPrice: number;
  readonly exercisePrice: number;
  readonly quantity: number;
  readonly conversionRatioScaled: number;
}): number {
  if (input.quantity <= 0 || input.settlementPrice <= input.exercisePrice) {
    return 0;
  }
  const spread = input.settlementPrice - input.exercisePrice;
  const numerator = assertSafeInt(
    spread * input.quantity * CONVERSION_RATIO_SCALE,
    "warrantPayoutNumerator",
  );
  return Math.floor(numerator / input.conversionRatioScaled);
}

interface WarrantPayment {
  readonly accountId: string;
  readonly payout: number;
  readonly tax: number;
  readonly cashUnit?: Currency;
}

function warrantPayoutPostings({ accountId, payout, tax, cashUnit: unit = VN_CASH_UNIT }: WarrantPayment): PostingDraft[] {
  if (payout <= 0) {
    return [];
  }
  return [
    {
      accountId: SYSTEM_ACCOUNT_ID,
      bucket: "sys.corporate",
      unit,
      amount: -payout,
      availableOn: null,
    },
    {
      accountId,
      bucket: "cash.available",
      unit,
      amount: payout - tax,
      availableOn: null,
    },
    {
      accountId: SYSTEM_ACCOUNT_ID,
      bucket: "sys.tax",
      unit,
      amount: tax,
      availableOn: null,
    },
  ];
}

/** Balanced ledger postings closing all CW buckets and paying net cash if ITM. */
export function warrantExpiryPostings(input: WarrantPayment & {
  readonly symbol: string;
  readonly holdings: WarrantHoldings;
}): readonly PostingDraft[] {
  const { accountId, symbol, holdings } = input;
  const pendingTotal = holdings.pendingLots.reduce((sum, lot) => sum + lot.quantity, 0);
  const totalShares = holdings.available + holdings.held + pendingTotal;

  return nonZeroPostings([
    { accountId, bucket: "sec.available", unit: symbol, amount: -holdings.available, availableOn: null },
    { accountId, bucket: "sec.held", unit: symbol, amount: -holdings.held, availableOn: null },
    ...holdings.pendingLots.map((lot) => ({
      accountId,
      bucket: "sec.pending" as const,
      unit: symbol,
      amount: -lot.quantity,
      availableOn: lot.availableOn,
    })),
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.corporate", unit: symbol, amount: totalShares, availableOn: null },
    ...warrantPayoutPostings(input),
  ]);
}
