import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { buildRuleSet } from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const SEED_PATH = resolve(CONTRACTS_DIR, "market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));

const INITIAL_FEE_BPS = 15;
const UPDATED_FEE_BPS = 20;
const VN30F_INITIAL_MARGIN_BPS = 1700;
const CASH_PAYMENT_FALLBACK_DAYS = 15;

describe("buildRuleSet", () => {
  it("picks the latest record effective on or before the date", () => {
    const later = {
      scope: "FEES",
      effectiveFrom: "2027-02-01",
      params: { tradeFeeBps: UPDATED_FEE_BPS, sellTaxBps: 10 },
    } as const;
    expect(buildRuleSet([...seed, later], "2027-01-31").fees.tradeFeeBps).toBe(INITIAL_FEE_BPS);
    expect(buildRuleSet([...seed, later], "2027-02-01").fees.tradeFeeBps).toBe(UPDATED_FEE_BPS);
  });

  it("throws RuleSetIncompleteError naming the missing scope", () => {
    expect(() =>
      buildRuleSet(
        seed.filter((record) => record.scope !== "MATCHING"),
        "2027-01-18",
      ),
    ).toThrow(/MATCHING/);
  });

  it("resolves CORPORATE_US with the 7-day Yahoo payment fallback", () => {
    expect(buildRuleSet(seed, "2030-01-07").corporateUs).toEqual({
      cashPaymentFallbackDays: 7,
      primarySource: "yahoo",
    });
    expect(() =>
      buildRuleSet(
        seed.filter((record) => record.scope !== "CORPORATE_US"),
        "2030-01-07",
      ),
    ).toThrow(/CORPORATE_US/);
  });

  it("resolves VN30F and requires CORPORATE", () => {
    const resolved = buildRuleSet(seed, "2030-01-07");
    expect(resolved.futures.initialMarginBps).toBe(VN30F_INITIAL_MARGIN_BPS);
    expect(resolved.corporate.cashPaymentFallbackDays).toBe(CASH_PAYMENT_FALLBACK_DAYS);
    expect(() =>
      buildRuleSet(
        seed.filter((record) => record.scope !== "CORPORATE"),
        "2030-01-07",
      ),
    ).toThrow(/CORPORATE/);
  });
});
