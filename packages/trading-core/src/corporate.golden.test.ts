import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  averageCostAfterStockDividend,
  cashDividendAmount,
  cashDividendPostings,
  stockDividendPostings,
  stockDividendShares,
} from "./corporate-actions.js";
import { isBalanced, SYSTEM_ACCOUNT_ID } from "./ledger.js";
import {
  parseConversionRatio,
  warrantExpiryPostings,
  warrantPayout,
  warrantSettlementPrice,
} from "./warrant-expiry.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const FIXTURES_DIR = resolve(CONTRACTS_DIR, "fixtures/rules");
const USER = "11111111-1111-4111-8111-111111111111";
const EXPECTED_PAIR_LEN = 2;
const EXPECTED_EXPIRY_POSTINGS = 6;
const FOUR_CLOSE_COUNT = 4;
const SAMPLE_CLOSE = 45_000;
const FOUR_CLOSES = Array.from({ length: FOUR_CLOSE_COUNT }, () => SAMPLE_CLOSE);

interface GoldenCase {
  readonly name: string;
  readonly fn: string;
  readonly input: Record<string, unknown>;
  readonly expected: number;
}

function loadCases(fileName: string): readonly GoldenCase[] {
  const raw = JSON.parse(readFileSync(resolve(FIXTURES_DIR, fileName), "utf8")) as {
    cases: readonly GoldenCase[];
  };
  return raw.cases;
}

describe("corporate-actions golden", () => {
  const cases = loadCases("corporate-actions.json");
  it.each(cases)("$fn: $name", ({ fn, input, expected }) => {
    if (fn === "cashDividendAmount") {
      expect(
        cashDividendAmount(input as { quantity: number; cashPerShare: number }),
      ).toBe(expected);
    } else if (fn === "stockDividendShares") {
      expect(
        stockDividendShares(
          input as { quantity: number; ratioNumerator: number; ratioDenominator: number },
        ),
      ).toBe(expected);
    } else if (fn === "averageCostAfterStockDividend") {
      expect(
        averageCostAfterStockDividend(
          input as { quantity: number; averageCost: number; newShares: number },
        ),
      ).toBe(expected);
    } else {
      throw new Error(`Unknown fn: ${fn}`);
    }
  });

  it("cashDividendPostings and stockDividendPostings are balanced and omit zero", () => {
    expect(cashDividendPostings({ accountId: USER, amount: 0 })).toEqual([]);
    const cash = cashDividendPostings({ accountId: USER, amount: 100_000 });
    expect(isBalanced(cash)).toBe(true);
    expect(cash).toHaveLength(EXPECTED_PAIR_LEN);

    expect(
      stockDividendPostings({ accountId: USER, symbol: "FPT", shares: 0, availableOn: "2030-02-01" }),
    ).toEqual([]);
    const shares = stockDividendPostings({
      accountId: USER,
      symbol: "FPT",
      shares: 15,
      availableOn: "2030-02-01",
    });
    expect(isBalanced(shares)).toBe(true);
    expect(shares).toHaveLength(EXPECTED_PAIR_LEN);
  });
});

describe("warrant-expiry golden", () => {
  const cases = loadCases("warrant-expiry.json");
  it.each(cases)("$fn: $name", ({ fn, input, expected }) => {
    if (fn === "parseConversionRatio") {
      expect(parseConversionRatio((input as { raw: string }).raw)).toBe(expected);
    } else if (fn === "warrantSettlementPrice") {
      expect(warrantSettlementPrice((input as { closes: number[] }).closes)).toBe(expected);
    } else if (fn === "warrantPayout") {
      expect(
        warrantPayout(
          input as {
            settlementPrice: number;
            exercisePrice: number;
            quantity: number;
            conversionRatioScaled: number;
          },
        ),
      ).toBe(expected);
    } else {
      throw new Error(`Unknown fn: ${fn}`);
    }
  });
});

describe("warrantExpiryPostings & validation", () => {
  it("warrantExpiryPostings closes every bucket and pays net of tax", () => {
    const postings = warrantExpiryPostings({
      accountId: USER,
      symbol: "CW1",
      holdings: {
        available: 800,
        held: 0,
        pendingLots: [{ symbol: "CW1", availableOn: "2030-01-14", quantity: 200 }],
      },
      payout: 1_250_000,
      tax: 1_250,
    });
    expect(postings).toEqual(
      expect.arrayContaining([
        { accountId: USER, bucket: "sec.available", unit: "CW1", amount: -800, availableOn: null },
        {
          accountId: USER,
          bucket: "sec.pending",
          unit: "CW1",
          amount: -200,
          availableOn: "2030-01-14",
        },
        {
          accountId: SYSTEM_ACCOUNT_ID,
          bucket: "sys.corporate",
          unit: "CW1",
          amount: 1000,
          availableOn: null,
        },
        {
          accountId: USER,
          bucket: "cash.available",
          unit: "VND",
          amount: 1_248_750,
          availableOn: null,
        },
      ]),
    );
    expect(postings).toHaveLength(EXPECTED_EXPIRY_POSTINGS);
    expect(isBalanced(postings)).toBe(true);
  });
});

describe("warrant-expiry validation", () => {
  it("parseConversionRatio rejects 5 decimals and zero", () => {
    expect(() => parseConversionRatio("1.23456")).toThrow(RangeError);
    expect(() => parseConversionRatio("0")).toThrow(RangeError);
    expect(() => parseConversionRatio("-2.5")).toThrow(RangeError);
    expect(() => parseConversionRatio("abc")).toThrow(RangeError);
  });

  it("warrantSettlementPrice refuses 4 closes", () => {
    expect(() => warrantSettlementPrice(FOUR_CLOSES)).toThrow(RangeError);
  });
});
