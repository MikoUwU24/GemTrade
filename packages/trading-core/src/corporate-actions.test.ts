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
const THREE_HALVES_COST = 66_667;
const THIRTY = 30;
const FIVE = 5;
const SIX = 6;
const MIXED_COST = 77_778;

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
  const base = { averageCost: AVG_COST_CENTS, quantityBefore: THREE, entitled: THREE };

  it("divides the cost by the ratio when there is no fraction (10:1 gives 10,000)", () => {
    expect(averageCostAfterSplit({ ...base, ratioNumerator: TEN, ratioDenominator: ONE, quantityAfter: THIRTY })).toBe(TEN_TO_ONE_COST);
  });

  it("takes the cashed-out fraction's cost out of the basis (3:2 on 3 gives 66,667)", () => {
    expect(averageCostAfterSplit({ ...base, ratioNumerator: THREE, ratioDenominator: TWO, quantityAfter: FOUR })).toBe(THREE_HALVES_COST);
  });

  it("keeps the full cost of post-split shares bought before the apply, minus only the fraction cost", () => {
    // 3 entitled + 2 bought post-split at cost 100,000 each (avg 100,000 over 5): total 500,000 - 33,333; 4 + 2 shares.
    expect(
      averageCostAfterSplit({ ...base, quantityBefore: FIVE, ratioNumerator: THREE, ratioDenominator: TWO, quantityAfter: SIX }),
    ).toBe(MIXED_COST);
  });

  it("leaves the cost alone when nothing remains", () => {
    expect(averageCostAfterSplit({ ...base, ratioNumerator: TEN, ratioDenominator: ONE, quantityAfter: ZERO })).toBe(AVG_COST_CENTS);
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
