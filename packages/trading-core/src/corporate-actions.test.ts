import { describe, expect, it } from "vitest";

import {
  averageCostAfterSplit,
  splitPostings,
  splitSharesOutcome,
} from "./corporate-actions.js";
import { isBalanced } from "./ledger.js";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const SYMBOL = "NVDA.US";
const AVG_COST_CENTS = 100_000;
const CLOSE_CENTS = 12_753;
const FOUR_SHARES = 4;
const HALF_SHARE_CASH = 6377;
const HALF_OF_ONE_DOLLAR_CLOSE = 50;
const TWO_SHARES = 2;
const TEN_TO_ONE_COST = 10_000;
const THREE_HALVES_COST = 67;
const REVERSE_TEN_COST = 1_000;

describe("splitSharesOutcome", () => {
  it("scales a 10:1 split exactly with no fractional share", () => {
    expect(
      splitSharesOutcome({ available: 3, pendingLots: [], ratioNumerator: 10, ratioDenominator: 1, previousClose: null }),
    ).toEqual({ available: 30, pendingLots: [], wholeShares: 30, fractionalCash: 0 });
  });

  it("pays the 0.5 fractional share of a 3:2 split at the previous close, half-up", () => {
    const outcome = splitSharesOutcome({
      available: 3,
      pendingLots: [],
      ratioNumerator: 3,
      ratioDenominator: 2,
      previousClose: CLOSE_CENTS,
    });
    expect(outcome.wholeShares).toBe(FOUR_SHARES);
    expect(outcome.available).toBe(FOUR_SHARES);
    expect(outcome.fractionalCash).toBe(HALF_SHARE_CASH);
  });

  it("scales each pending lot and puts the rounding remainder in the available bucket", () => {
    const outcome = splitSharesOutcome({
      available: 1,
      pendingLots: [{ availableOn: "2030-01-10", quantity: 1 }, { availableOn: "2030-01-11", quantity: 1 }],
      ratioNumerator: 3,
      ratioDenominator: 2,
      previousClose: 100,
    });
    expect(outcome.wholeShares).toBe(FOUR_SHARES);
    expect(outcome.pendingLots).toEqual([
      { availableOn: "2030-01-10", quantity: 1 },
      { availableOn: "2030-01-11", quantity: 1 },
    ]);
    expect(outcome.available).toBe(TWO_SHARES);
    expect(outcome.fractionalCash).toBe(HALF_OF_ONE_DOLLAR_CLOSE);
  });

  it("shrinks holdings on a 1:10 reverse split and pays the leftover fraction", () => {
    const outcome = splitSharesOutcome({
      available: 15,
      pendingLots: [],
      ratioNumerator: 1,
      ratioDenominator: 10,
      previousClose: 2_000,
    });
    expect(outcome).toEqual({ available: 1, pendingLots: [], wholeShares: 1, fractionalCash: 1_000 });
  });

  it("refuses a fractional payout without a previous close", () => {
    expect(() =>
      splitSharesOutcome({ available: 3, pendingLots: [], ratioNumerator: 3, ratioDenominator: 2, previousClose: null }),
    ).toThrow(/previous close/);
  });
});

describe("averageCostAfterSplit", () => {
  it("divides the per-share cost by the ratio, half-up", () => {
    expect(averageCostAfterSplit({ averageCost: AVG_COST_CENTS, ratioNumerator: 10, ratioDenominator: 1 })).toBe(TEN_TO_ONE_COST);
    expect(averageCostAfterSplit({ averageCost: 100, ratioNumerator: 3, ratioDenominator: 2 })).toBe(THREE_HALVES_COST);
    expect(averageCostAfterSplit({ averageCost: 100, ratioNumerator: 1, ratioDenominator: 10 })).toBe(REVERSE_TEN_COST);
  });
});

describe("splitPostings", () => {
  it("posts balanced share deltas and the USD fractional payout", () => {
    const postings = splitPostings({
      accountId: ACCOUNT,
      symbol: SYMBOL,
      available: 3,
      pendingLots: [],
      ratioNumerator: 3,
      ratioDenominator: 2,
      previousClose: CLOSE_CENTS,
      cashUnit: "USD",
    });
    expect(isBalanced(postings)).toBe(true);
    expect(postings.filter((posting) => posting.accountId === ACCOUNT)).toEqual([
      { accountId: ACCOUNT, bucket: "sec.available", unit: SYMBOL, amount: 1, availableOn: null },
      { accountId: ACCOUNT, bucket: "cash.available", unit: "USD", amount: 6377, availableOn: null },
    ]);
  });

  it("posts a negative lot delta against the lot's own availableOn on a reverse split", () => {
    const postings = splitPostings({
      accountId: ACCOUNT,
      symbol: SYMBOL,
      available: 0,
      pendingLots: [{ availableOn: "2030-01-10", quantity: 20 }],
      ratioNumerator: 1,
      ratioDenominator: 10,
      previousClose: null,
      cashUnit: "USD",
    });
    expect(isBalanced(postings)).toBe(true);
    expect(postings.filter((posting) => posting.accountId === ACCOUNT)).toEqual([
      { accountId: ACCOUNT, bucket: "sec.pending", unit: SYMBOL, amount: -18, availableOn: "2030-01-10" },
    ]);
  });
});
