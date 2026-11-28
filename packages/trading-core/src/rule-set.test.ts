import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { buildRuleSet } from "./index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_PATH = resolve(HERE, "../../contracts/market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));

const INITIAL_FEE_BPS = 15;
const UPDATED_FEE_BPS = 20;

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
});
