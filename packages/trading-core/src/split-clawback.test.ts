import { describe, expect, it } from "vitest";

import { isBalanced } from "./ledger.js";
import { splitClawback, splitClawbackPostings } from "./split-clawback.js";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const NINE_SHORT = -9;
const EX_CLOSE = 2_000;
const OWED = 18_000;
const RICH = 50_000;
const POOR = 5_000;
const POOR_UNCOVERED = 13_000;

describe("splitClawback (BR-194)", () => {
  it("debits the whole shortfall at the ex-date close when the wallet covers it", () => {
    expect(splitClawback({ shortfall: NINE_SHORT, exDateClose: EX_CLOSE, cashAvailable: RICH })).toEqual({
      owed: OWED,
      debited: OWED,
      uncovered: 0,
    });
  });

  it("debits only what the wallet holds and reports the rest as uncovered", () => {
    expect(splitClawback({ shortfall: NINE_SHORT, exDateClose: EX_CLOSE, cashAvailable: POOR })).toEqual({
      owed: OWED,
      debited: POOR,
      uncovered: POOR_UNCOVERED,
    });
  });

  it("never debits a negative or empty wallet", () => {
    expect(splitClawback({ shortfall: NINE_SHORT, exDateClose: EX_CLOSE, cashAvailable: -1 })).toEqual({
      owed: OWED,
      debited: 0,
      uncovered: OWED,
    });
  });

  it("owes nothing without a shortfall", () => {
    expect(splitClawback({ shortfall: 0, exDateClose: EX_CLOSE, cashAvailable: RICH })).toEqual({ owed: 0, debited: 0, uncovered: 0 });
  });
});

describe("splitClawbackPostings", () => {
  it("moves the debited cash from cash.available to sys.corporate", () => {
    const postings = splitClawbackPostings({ accountId: ACCOUNT, amount: POOR, cashUnit: "USD" });
    expect(postings).toEqual([
      { accountId: ACCOUNT, bucket: "cash.available", unit: "USD", amount: -POOR, availableOn: null },
      { accountId: expect.any(String), bucket: "sys.corporate", unit: "USD", amount: POOR, availableOn: null },
    ]);
    expect(isBalanced(postings)).toBe(true);
  });

  it("posts nothing for a zero debit", () => {
    expect(splitClawbackPostings({ accountId: ACCOUNT, amount: 0, cashUnit: "USD" })).toEqual([]);
  });
});
