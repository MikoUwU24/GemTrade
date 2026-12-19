import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  corporateRuleParamsSchema,
  futuresRuleParamsSchema,
  intlFeeRuleParamsSchema,
  priceLimitTableSchema,
  marketRulesSeedSchema,
  ruleSetRecordSchema,
  tickTableSchema,
} from "./market-rules.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_PATH = resolve(HERE, "../market-rules/seed.json");

describe("marketRulesSeedSchema", () => {
  it("seed.json parses and covers every scope once", () => {
    const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
    expect(seed.map((record) => record.scope).sort()).toEqual([
      "CORPORATE",
      "CORPORATE_INTL",
      "CORPORATE_US",
      "CW",
      "FEES",
      "HNX",
      "HOSE",
      "LSE",
      "LSE_FEES",
      "MATCHING",
      "PARIS",
      "PARIS_FEES",
      "TSE",
      "TSE_FEES",
      "UPCOM",
      "US",
      "US_FEES",
      "VN30F",
      "XETRA",
      "XETRA_FEES",
    ]);
    expect(new Set(seed.map((record) => record.effectiveFrom))).toEqual(new Set(["2000-01-01"]));
  });

  it("VN30F and CORPORATE seeds carry §6.5 / BR-47/48 values and margin threshold defaults", () => {
    const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
    expect(seed.find((record) => record.scope === "VN30F")?.params).toEqual({
      lotSize: 1,
      tickSizes: [{ minPrice: 0, tick: 1 }],
      bandBps: 700,
      initialMarginBps: 1700,
      feePerContract: 20_000,
      taxBps: 5,
      marginWarnBps: 8000,
      marginLiquidateBps: 9000,
    });
    expect(seed.find((record) => record.scope === "CORPORATE")?.params).toEqual({
      cashPaymentFallbackDays: 15,
      stockDividendLockDays: 20,
      primarySource: "dnse",
    });
  });
});

describe("futuresRuleParamsSchema margin thresholds", () => {
  const DEFAULT_WARN_BPS = 8_000;
  const DEFAULT_LIQUIDATE_BPS = 9_000;

  it("VN30F params without thresholds default to 8000/9000 and reject warn >= liquidate", () => {
    const base = {
      lotSize: 1,
      tickSizes: [{ minPrice: 0, tick: 1 }],
      bandBps: 700,
      initialMarginBps: 1700,
      feePerContract: 20_000,
      taxBps: 5,
    };
    const parsed = futuresRuleParamsSchema.parse(base);
    expect(parsed.marginWarnBps).toBe(DEFAULT_WARN_BPS);
    expect(parsed.marginLiquidateBps).toBe(DEFAULT_LIQUIDATE_BPS);

    expect(
      futuresRuleParamsSchema.safeParse({ ...base, marginWarnBps: 9000, marginLiquidateBps: 9000 })
        .success,
    ).toBe(false);
    expect(
      futuresRuleParamsSchema.safeParse({ ...base, marginWarnBps: 9500, marginLiquidateBps: 9000 })
        .success,
    ).toBe(false);
    expect(
      futuresRuleParamsSchema.safeParse({ ...base, marginWarnBps: 7500, marginLiquidateBps: 8500 })
        .success,
    ).toBe(true);
  });
});

describe("marketRulesSeedSchema details", () => {

  it("HOSE seed carries the §6.4 values", () => {
    const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
    const hose = seed.find((record) => record.scope === "HOSE");
    expect(hose?.params).toEqual({
      lotSize: 100,
      bandBps: 700,
      settlementDays: 2,
      tickSizes: {
        stock: [
          { minPrice: 0, tick: 10 },
          { minPrice: 10_000, tick: 50 },
          { minPrice: 50_000, tick: 100 },
        ],
        etf: [{ minPrice: 0, tick: 10 }],
      },
    });
  });

  it("rejects a tick table that does not start at 0 or is not ascending", () => {
    expect(tickTableSchema.safeParse([{ minPrice: 5, tick: 10 }]).success).toBe(false);
    expect(
      tickTableSchema.safeParse([
        { minPrice: 0, tick: 10 },
        { minPrice: 0, tick: 50 },
      ]).success,
    ).toBe(false);
  });
});

describe("S6 ruleSetRecordSchema", () => {
  it("accepts VN30F and CORPORATE records", () => {
    expect(
      ruleSetRecordSchema.parse({
        scope: "VN30F",
        effectiveFrom: "2000-01-01",
        params: {
          lotSize: 1,
          tickSizes: [{ minPrice: 0, tick: 1 }],
          bandBps: 700,
          initialMarginBps: 1700,
          feePerContract: 20000,
          taxBps: 5,
        },
      }).scope,
    ).toBe("VN30F");
    expect(
      ruleSetRecordSchema.parse({
        scope: "CORPORATE",
        effectiveFrom: "2000-01-01",
        params: {
          cashPaymentFallbackDays: 15,
          stockDividendLockDays: 20,
          primarySource: "dnse",
        },
      }).scope,
    ).toBe("CORPORATE");
    expect(
      corporateRuleParamsSchema.safeParse({
        cashPaymentFallbackDays: 0,
        stockDividendLockDays: 20,
        primarySource: "dnse",
      }).success,
    ).toBe(false);
    expect(
      corporateRuleParamsSchema.safeParse({
        cashPaymentFallbackDays: 15,
        stockDividendLockDays: 20,
        primarySource: "manual",
      }).success,
    ).toBe(false);
    // DNSE is the only automatic source; Python raises LookupError on any other primary.
    expect(
      corporateRuleParamsSchema.safeParse({
        cashPaymentFallbackDays: 15,
        stockDividendLockDays: 20,
        primarySource: "vnstock",
      }).success,
    ).toBe(false);
  });
});

describe("EU and TSE rule params (D7, D8, E3)", () => {
  it("rejects an unknown buy-tax scope", () => {
    expect(
      intlFeeRuleParamsSchema.safeParse({ buyFeeBps: 10, sellFeeBps: 10, buyTaxBps: 0, buyTaxScope: "some" }).success,
    ).toBe(false);
  });

  it("requires price-limit bounds ascending with one open-ended last row", () => {
    expect(priceLimitTableSchema.safeParse([{ belowRef: 1000, limit: 300 }, { belowRef: null, limit: 500 }]).success).toBe(true);
    expect(priceLimitTableSchema.safeParse([{ belowRef: 1000, limit: 300 }]).success).toBe(false);
    expect(priceLimitTableSchema.safeParse([{ belowRef: 2000, limit: 300 }, { belowRef: 1000, limit: 400 }, { belowRef: null, limit: 500 }]).success).toBe(false);
    expect(priceLimitTableSchema.safeParse([{ belowRef: null, limit: 300 }, { belowRef: null, limit: 500 }]).success).toBe(false);
  });

  it("seeds stamp duty on every LSE buy and FTT only on flagged Paris buys", () => {
    const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
    expect(seed.find((record) => record.scope === "LSE_FEES")?.params).toEqual({ buyFeeBps: 10, sellFeeBps: 10, buyTaxBps: 50, buyTaxScope: "all" });
    expect(seed.find((record) => record.scope === "PARIS_FEES")?.params).toEqual({ buyFeeBps: 10, sellFeeBps: 10, buyTaxBps: 40, buyTaxScope: "ftt_flagged" });
  });
});
