import { describe, expect, it } from "vitest";

import costCases from "./split-cost-cases.json" with { type: "json" };

import { averageCostAfterSplit, cashDividendAmount, splitOutcome, splitPostings } from "./corporate-actions.js";
import { isBalanced } from "./ledger.js";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const SYMBOL = "NVDA.US";
const CLOSE_CENTS = 12_753;
const ONE = 1;
const TWO = 2;
const THREE = 3;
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
const TWENTY = 20;
const EIGHTEEN_DEBIT = -18;
const FOURTEEN_DEBIT = -14;
const AVG_COST_CENTS = 100_000;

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

interface CostCase {
  readonly name: string;
  readonly n: number;
  readonly d: number;
  readonly entitled: number;
  readonly before: number;
  readonly delta: number;
  readonly avg: number;
  readonly after: number;
  readonly expected: number;
}

describe("averageCostAfterSplit", () => {
  it.each(costCases as CostCase[])("$name gives $after shares at $expected", (row) => {
    expect(row.before + row.delta).toBe(row.after);
    expect(
      averageCostAfterSplit({
        averageCost: row.avg,
        quantityBefore: row.before,
        entitled: row.entitled,
        appliedDelta: row.delta,
        ratioNumerator: row.n,
        ratioDenominator: row.d,
      }),
    ).toBe(row.expected);
  });

  it("leaves the cost alone when nothing remains", () => {
    expect(
      averageCostAfterSplit({
        averageCost: AVG_COST_CENTS, quantityBefore: THREE, entitled: THREE, appliedDelta: -THREE,
        ratioNumerator: ONE, ratioDenominator: TEN,
      }),
    ).toBe(AVG_COST_CENTS);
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

const RATE_0_2675_USD_1E4 = 2675;
const RATE_0_2625_USD_1E4 = 2625;
const US_RATE_SCALE = 2;
const EIGHTY_CENTS = 80;
const THOUSAND_SHARES = 1000;
const TWO_HUNDRED_SIXTY_TWO_FIFTY = 26_250;
const VND_PER_SHARE = 1_500;
const VND_TOTAL = 4_500;
const ONE_RATE_UNIT = 1;
const NINETY_NINE = 99;

describe("cashDividendAmount with a scaled US rate (I5)", () => {
  it("pays floor(qty x rate_1e4 / 100) cents: 0.2675 USD x 3 shares = 0.8025 -> 80 cents", () => {
    expect(cashDividendAmount({ quantity: THREE, cashPerShare: RATE_0_2675_USD_1E4, cashPerShareScale: US_RATE_SCALE })).toBe(
      EIGHTY_CENTS,
    );
  });

  it("does not round the rate per share first: 0.2625 USD x 1,000 shares = 262.50 USD", () => {
    expect(
      cashDividendAmount({ quantity: THOUSAND_SHARES, cashPerShare: RATE_0_2625_USD_1E4, cashPerShareScale: US_RATE_SCALE }),
    ).toBe(TWO_HUNDRED_SIXTY_TWO_FIFTY);
  });

  it("floors a sub-cent total to zero and leaves unscaled VND unchanged", () => {
    expect(cashDividendAmount({ quantity: NINETY_NINE, cashPerShare: ONE_RATE_UNIT, cashPerShareScale: US_RATE_SCALE })).toBe(0);
    expect(cashDividendAmount({ quantity: THREE, cashPerShare: VND_PER_SHARE })).toBe(VND_TOTAL);
    expect(cashDividendAmount({ quantity: THREE, cashPerShare: VND_PER_SHARE, cashPerShareScale: 0 })).toBe(VND_TOTAL);
  });
});
