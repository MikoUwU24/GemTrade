import { describe, expect, it } from "vitest";

import { buyFillPostings, holdPostings, releasePostings, sellFillPostings } from "./equity-postings.js";
import {
  basePolicy,
  cashDividendPostings,
  derivativesPolicy,
  isBalanced,
  markToMarketPostings,
  openingPostings,
  type PostingDraft,
  SYSTEM_ACCOUNT_ID,
  warrantExpiryPostings,
} from "./index.js";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const PRINCIPAL = 10_000_000;
const AVAILABLE = "cash.available";
const ORDER = { accountId: ACCOUNT, symbol: "FPT", side: "buy", quantity: 100 } as const;
const WARRANT = {
  accountId: ACCOUNT,
  symbol: "CW1",
  holdings: { available: 1, held: 0, pendingLots: [] },
  payout: 1_000,
  tax: 1,
};
const US_ORDER = { accountId: ACCOUNT, symbol: "AAPL.US", side: "buy", quantity: 1 } as const;
const FILL = { ...US_ORDER, fill: { quantity: 1, price: 33_865 }, availableOn: "2030-01-08" };
const COST = FILL.fill.price;
const USD_HOLD = 34_000;
const TAX = 5;

describe("VN cash postings (RF3)", () => {
  it("keeps VND on both policies, including all cash legs of holds, releases and MTM", () => {
    expect(basePolicy.cashUnit).toBe("VND");
    expect(derivativesPolicy.cashUnit).toBe("VND");
    for (const postings of [
      basePolicy.holdPostings({ ...ORDER, holdCash: PRINCIPAL }),
      basePolicy.releasePostings({ ...ORDER, unfilledQuantity: ORDER.quantity, heldCashRemaining: PRINCIPAL }),
      derivativesPolicy.openingPostings({ accountId: ACCOUNT, initialCash: PRINCIPAL }),
      markToMarketPostings({ accountId: ACCOUNT, symbol: "F1", pnl: -PRINCIPAL }),
      cashDividendPostings({ accountId: ACCOUNT, amount: PRINCIPAL }),
      openingPostings({ accountId: ACCOUNT, initialCash: PRINCIPAL }),
    ]) {
      expect(postings.map((entry) => entry.unit)).toEqual(["VND", "VND"]);
      expect(isBalanced(postings)).toBe(true);
    }
  });

  it("retains the original opening journal order and amounts", () => {
    expect(openingPostings({ accountId: ACCOUNT, initialCash: PRINCIPAL })).toEqual([
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.capital", unit: "VND", amount: -PRINCIPAL, availableOn: null },
      { accountId: ACCOUNT, bucket: AVAILABLE, unit: "VND", amount: PRINCIPAL, availableOn: null },
    ]);
  });
});

describe("cash-unit arguments", () => {
  it("uses the requested wallet on both sides of opening and dividend journals", () => {
    for (const postings of [
      openingPostings({ accountId: ACCOUNT, initialCash: PRINCIPAL, cashUnit: "USD" }),
      cashDividendPostings({ accountId: ACCOUNT, amount: PRINCIPAL, cashUnit: "USD" }),
    ]) {
      expect(postings.map((entry) => entry.unit)).toEqual(["USD", "USD"]);
      expect(isBalanced(postings)).toBe(true);
    }
  });

  it("changes only the cash legs of warrant payouts, including tax", () => {
    const postings = warrantExpiryPostings({ ...WARRANT, cashUnit: "USD" });
    expect(postings.map((entry) => entry.unit)).toEqual(["CW1", "CW1", "USD", "USD", "USD"]);
    expect(isBalanced(postings)).toBe(true);
  });

  it("retains share units while reserving and releasing only the selected wallet", () => {
    const held = holdPostings({ ...US_ORDER, holdCash: USD_HOLD }, "USD");
    const released = releasePostings({ ...US_ORDER, unfilledQuantity: 1, heldCashRemaining: USD_HOLD }, "USD");
    expect(held).toEqual([
      { accountId: ACCOUNT, bucket: AVAILABLE, unit: "USD", amount: -USD_HOLD, availableOn: null },
      { accountId: ACCOUNT, bucket: "cash.held", unit: "USD", amount: USD_HOLD, availableOn: null },
    ]);
    expect(released).toEqual([
      { accountId: ACCOUNT, bucket: "cash.held", unit: "USD", amount: -USD_HOLD, availableOn: null },
      { accountId: ACCOUNT, bucket: AVAILABLE, unit: "USD", amount: USD_HOLD, availableOn: null },
    ]);
    const buy = buyFillPostings(FILL, "USD", { cost: COST, fee: 0, cashReleased: USD_HOLD });
    expect(buy.postings).toEqual([
      { accountId: ACCOUNT, bucket: "cash.held", unit: "USD", amount: -USD_HOLD, availableOn: null },
      { accountId: ACCOUNT, bucket: AVAILABLE, unit: "USD", amount: USD_HOLD - COST, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "USD", amount: COST, availableOn: null },
      { accountId: ACCOUNT, bucket: "sec.pending", unit: FILL.symbol, amount: 1, availableOn: FILL.availableOn },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: FILL.symbol, amount: -1, availableOn: null },
    ]);
    const sell = sellFillPostings(FILL, "USD", { cost: COST, fee: 0, tax: TAX });
    expect(sell.postings).toEqual([
      { accountId: ACCOUNT, bucket: "sec.held", unit: FILL.symbol, amount: -1, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: FILL.symbol, amount: 1, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "USD", amount: -COST, availableOn: null },
      { accountId: ACCOUNT, bucket: AVAILABLE, unit: "USD", amount: COST - TAX, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.tax", unit: "USD", amount: TAX, availableOn: null },
    ]);
  });
});

function entry(amount: number, unit = "USD"): PostingDraft {
  return { accountId: ACCOUNT, bucket: AVAILABLE, unit, amount, availableOn: null };
}

describe("per-unit journal balance", () => {
  it("rejects cross-currency cancellation and invalid postings", () => {
    expect(isBalanced([])).toBe(false);
    expect(isBalanced([entry(1), entry(-1, "EUR")])).toBe(false);
    expect(isBalanced([entry(0), entry(0)])).toBe(false);
    const fractionalCent = 0.5;
    expect(isBalanced([entry(fractionalCent), entry(-fractionalCent)])).toBe(false);
    const unsafe = Number.MAX_SAFE_INTEGER + 1;
    expect(isBalanced([entry(unsafe), entry(-unsafe)])).toBe(false);
  });

  it("retains a one-cent imbalance even if intermediate sums exceed the safe integer range", () => {
    const max = Number.MAX_SAFE_INTEGER;
    const postings = [entry(max), entry(1), entry(1), entry(-max), entry(-1)];
    expect(isBalanced(postings)).toBe(false);
    expect(isBalanced([...postings, entry(-1)])).toBe(true);
  });
});
