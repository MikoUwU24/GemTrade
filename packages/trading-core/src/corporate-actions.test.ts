import { describe, expect, it } from "vitest";

import { averageCostAfterSplit, splitOutcome, splitPostings } from "./corporate-actions.js";
import { isBalanced } from "./ledger.js";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const SYMBOL = "NVDA.US";
const CLOSE_CENTS = 12_753;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const FOUR = 4;
const TEN = 10;
const NINE_SHARES_DELTA = 27;
const HALF_SHARE_CASH = 6377;
const HALF_CENT_CLOSE = 100;
const HALF_CENT_CASH = 50;
const FIFTEEN = 15;
const REVERSE_FRACTION_CASH = 1_000;
const REVERSE_CLOSE = 2_000;
const FIVE_LEFT = 5;
const MISSING_DEBIT = -9;
const ZERO = 0;
const TWENTY = 20;
const EIGHTEEN_DEBIT = -18;
const FOURTEEN_DEBIT = -14;
const AVG_COST_CENTS = 100_000;
const TEN_TO_ONE_COST = 10_000;
const THREE_HALVES_COST = 75_000;
const SELLER_COST = 11_111;
const SELLER_RESULT = 27;

describe("splitOutcome", () => {
  it("credits 27 whole shares for 3 entitled shares on 10:1 with no fraction", () => {
    expect(
      splitOutcome({ entitled: THREE, available: 0, ratioNumerator: TEN, ratioDenominator: ONE, previousClose: null }),
    ).toEqual({ appliedDelta: NINE_SHARES_DELTA, shortfall: 0, fractionalCash: 0 });
  });

  it("pays the 0.5 fractional share of 3:2 on 3 shares at the previous close, half-up", () => {
    expect(
      splitOutcome({ entitled: THREE, available: THREE, ratioNumerator: THREE, ratioDenominator: TWO, previousClose: CLOSE_CENTS }),
    ).toEqual({ appliedDelta: ONE, shortfall: 0, fractionalCash: HALF_SHARE_CASH });
    expect(
      splitOutcome({ entitled: THREE, available: THREE, ratioNumerator: THREE, ratioDenominator: TWO, previousClose: HALF_CENT_CLOSE })
        .fractionalCash,
    ).toBe(HALF_CENT_CASH);
  });

  it("debits a 1:10 reverse split from available and pays the leftover fraction", () => {
    expect(
      splitOutcome({ entitled: FIFTEEN, available: FIFTEEN, ratioNumerator: ONE, ratioDenominator: TEN, previousClose: REVERSE_CLOSE }),
    ).toEqual({ appliedDelta: FOURTEEN_DEBIT, shortfall: 0, fractionalCash: REVERSE_FRACTION_CASH });
  });

  it("limits a reverse-split debit to what is still available and reports the shortfall", () => {
    const outcome = splitOutcome({ entitled: FIFTEEN, available: FIVE_LEFT, ratioNumerator: ONE, ratioDenominator: TEN, previousClose: REVERSE_CLOSE });
    expect(outcome).toMatchObject({ appliedDelta: -FIVE_LEFT, shortfall: MISSING_DEBIT });
  });

  it("refuses a fractional payout without a previous close", () => {
    expect(() =>
      splitOutcome({ entitled: THREE, available: THREE, ratioNumerator: THREE, ratioDenominator: TWO, previousClose: null }),
    ).toThrow(/previous close/);
  });
});

describe("averageCostAfterSplit", () => {
  it("keeps the entitled total cost over the resulting holding, half-up", () => {
    expect(averageCostAfterSplit({ averageCost: AVG_COST_CENTS, entitled: THREE, resultingQuantity: SELLER_RESULT + THREE })).toBe(TEN_TO_ONE_COST);
    expect(averageCostAfterSplit({ averageCost: AVG_COST_CENTS, entitled: THREE, resultingQuantity: FOUR })).toBe(THREE_HALVES_COST);
    expect(averageCostAfterSplit({ averageCost: AVG_COST_CENTS, entitled: THREE, resultingQuantity: SELLER_RESULT })).toBe(SELLER_COST);
  });

  it("leaves the cost alone when nothing remains", () => {
    expect(averageCostAfterSplit({ averageCost: AVG_COST_CENTS, entitled: THREE, resultingQuantity: ZERO })).toBe(AVG_COST_CENTS);
  });
});

describe("splitPostings", () => {
  it("posts a balanced available delta and the USD fractional payout", () => {
    const postings = splitPostings({
      accountId: ACCOUNT, symbol: SYMBOL, entitled: THREE, available: THREE,
      ratioNumerator: THREE, ratioDenominator: TWO, previousClose: CLOSE_CENTS, cashUnit: "USD",
    });
    expect(isBalanced(postings)).toBe(true);
    expect(postings.filter((posting) => posting.accountId === ACCOUNT)).toEqual([
      { accountId: ACCOUNT, bucket: "sec.available", unit: SYMBOL, amount: ONE, availableOn: null },
      { accountId: ACCOUNT, bucket: "cash.available", unit: "USD", amount: HALF_SHARE_CASH, availableOn: null },
    ]);
  });

  it("posts a negative available delta on a reverse split", () => {
    const postings = splitPostings({
      accountId: ACCOUNT, symbol: SYMBOL, entitled: TWENTY, available: TWENTY,
      ratioNumerator: ONE, ratioDenominator: TEN, previousClose: null, cashUnit: "USD",
    });
    expect(isBalanced(postings)).toBe(true);
    expect(postings.filter((posting) => posting.accountId === ACCOUNT)).toEqual([
      { accountId: ACCOUNT, bucket: "sec.available", unit: SYMBOL, amount: EIGHTEEN_DEBIT, availableOn: null },
    ]);
  });
});
