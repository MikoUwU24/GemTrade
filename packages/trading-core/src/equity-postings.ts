import type { Currency } from "@gemtrade/contracts";

import { nonZeroPostings, type PostingDraft, SYSTEM_ACCOUNT_ID } from "./ledger.js";
import type { FillInput, FillOutcome, HoldInput, ReleaseInput, SettlementInput } from "./policy.js";

type EquityFill = Pick<FillInput, "accountId" | "symbol" | "fill" | "availableOn">;

export function holdPostings(input: HoldInput, cashUnit: Currency): readonly PostingDraft[] {
  if (input.side === "buy") {
    return nonZeroPostings([
      { accountId: input.accountId, bucket: "cash.available", unit: cashUnit, amount: -input.holdCash, availableOn: null },
      { accountId: input.accountId, bucket: "cash.held", unit: cashUnit, amount: input.holdCash, availableOn: null },
    ]);
  }
  return nonZeroPostings([
    { accountId: input.accountId, bucket: "sec.available", unit: input.symbol, amount: -input.quantity, availableOn: null },
    { accountId: input.accountId, bucket: "sec.held", unit: input.symbol, amount: input.quantity, availableOn: null },
  ]);
}

export function buyFillPostings(
  input: EquityFill,
  cashUnit: Currency,
  amounts: { readonly cost: number; readonly fee: number; readonly cashReleased: number; readonly tax?: number },
): FillOutcome {
  const { accountId, symbol, fill, availableOn } = input;
  const { cost, fee, cashReleased, tax = 0 } = amounts;
  const refund = cashReleased - cost - fee - tax;
  return {
    fee,
    tax,
    cashReleased,
    postings: nonZeroPostings([
      { accountId, bucket: "cash.held", unit: cashUnit, amount: -cashReleased, availableOn: null },
      { accountId, bucket: "cash.available", unit: cashUnit, amount: refund, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: cashUnit, amount: cost, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.fees", unit: cashUnit, amount: fee, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.tax", unit: cashUnit, amount: tax, availableOn: null },
      { accountId, bucket: "sec.pending", unit: symbol, amount: fill.quantity, availableOn },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: symbol, amount: -fill.quantity, availableOn: null },
    ]),
  };
}

export function sellFillPostings(
  input: EquityFill,
  cashUnit: Currency,
  amounts: { readonly cost: number; readonly fee: number; readonly tax: number },
): FillOutcome {
  const { accountId, symbol, fill } = input;
  const { cost, fee, tax } = amounts;
  const proceeds = cost - fee - tax;
  return {
    fee,
    tax,
    cashReleased: 0,
    postings: nonZeroPostings([
      { accountId, bucket: "sec.held", unit: symbol, amount: -fill.quantity, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: symbol, amount: fill.quantity, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: cashUnit, amount: -cost, availableOn: null },
      { accountId, bucket: "cash.available", unit: cashUnit, amount: proceeds, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.fees", unit: cashUnit, amount: fee, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.tax", unit: cashUnit, amount: tax, availableOn: null },
    ]),
  };
}

export function releasePostings(input: ReleaseInput, cashUnit: Currency): readonly PostingDraft[] {
  if (input.side === "buy") {
    return nonZeroPostings([
      { accountId: input.accountId, bucket: "cash.held", unit: cashUnit, amount: -input.heldCashRemaining, availableOn: null },
      { accountId: input.accountId, bucket: "cash.available", unit: cashUnit, amount: input.heldCashRemaining, availableOn: null },
    ]);
  }
  return nonZeroPostings([
    { accountId: input.accountId, bucket: "sec.held", unit: input.symbol, amount: -input.unfilledQuantity, availableOn: null },
    { accountId: input.accountId, bucket: "sec.available", unit: input.symbol, amount: input.unfilledQuantity, availableOn: null },
  ]);
}

export function settlementPostings(input: SettlementInput): readonly PostingDraft[] {
  const postings: PostingDraft[] = [];
  for (const lot of input.dueLots) {
    if (lot.quantity <= 0) continue;
    postings.push(
      { accountId: input.accountId, bucket: "sec.pending", unit: lot.symbol, amount: -lot.quantity, availableOn: lot.availableOn },
      { accountId: input.accountId, bucket: "sec.available", unit: lot.symbol, amount: lot.quantity, availableOn: null },
    );
  }
  return postings;
}
