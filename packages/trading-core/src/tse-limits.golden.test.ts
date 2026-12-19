import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { buildRuleSet } from "./rule-set.js";
import { priceLimitAt, tsePriceBand } from "./tse-limits.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const SEED = marketRulesSeedSchema.parse(JSON.parse(readFileSync(resolve(CONTRACTS_DIR, "market-rules/seed.json"), "utf8")));
const TSE = buildRuleSet(SEED, "2031-03-03").intl.tse.rules;
const TABLE = TSE.priceLimits ?? [];

// TSE prices are tenths of a yen (price_scale 1): 25_000 is 2 500 ¥.
describe("TSE daily price limits (D9, E2)", () => {
  it.each([
    { ref: 9_990, limit: 1_500, note: "999 ¥ → 150 ¥" },
    { ref: 10_000, limit: 3_000, note: "1 000 ¥ → 300 ¥" },
    { ref: 25_000, limit: 5_000, note: "2 500 ¥ → 500 ¥" },
    { ref: 500_000_000, limit: 100_000_000, note: "50 000 000 ¥ → open-ended 10 000 000 ¥" },
  ])("limit for ref $ref is $limit ($note)", ({ ref, limit }) => {
    expect(priceLimitAt(ref, TABLE)).toBe(limit);
  });

  it.each([
    { ref: 25_000, ceiling: 30_000, floor: 20_000, note: "2 500 ¥ → 3 000 / 2 000 ¥" },
    { ref: 500, ceiling: 800, floor: 200, note: "50 ¥, limit 30 ¥ → 80 / 20 ¥" },
    { ref: 150, ceiling: 450, floor: 10, note: "15 ¥, limit 30 ¥: floor clamps to one 1 ¥ tick" },
    { ref: 28_340, ceiling: 33_300, floor: 23_340, note: "2 834 ¥: 3 334 ¥ is off the 5 ¥ tick, ceiling rounds down to 3 330 ¥" },
    { ref: 35_550, ceiling: 42_550, floor: 28_550, note: "3 555 ¥, limit 700 ¥: both bounds already on a tick" },
    { ref: 34_980, ceiling: 41_950, floor: 27_980, note: "3 498 ¥, limit 700 ¥: 4 198 ¥ rounds down to 4 195 ¥" },
    { ref: 60_030, ceiling: 70_000, floor: 50_100, note: "6 003 ¥, limit 1 000 ¥: floor 5 003 ¥ rounds up to 5 010 ¥" },
  ])("band for ref $ref ($note)", ({ ref, ceiling, floor }) => {
    expect(tsePriceBand(ref, TSE)).toEqual({ ceiling, floor });
  });

  it.each([{ lotSize: 100, fiveYenBandStart: 30_001, fiveYenTick: 50 }])(
    "seeds lot $lotSize and the 5-yen tick from $fiveYenBandStart",
    ({ lotSize, fiveYenBandStart, fiveYenTick }) => {
      expect(TSE.lotSize).toBe(lotSize);
      expect(TSE.tickSizes.find((entry) => entry.minPrice === fiveYenBandStart)?.tick).toBe(fiveYenTick);
    },
  );

  it("refuses a market without a price-limit table", () => {
    expect(() => tsePriceBand(TABLE[0]?.limit ?? 1, { ...TSE, priceLimits: null })).toThrow(/price-limit table/);
  });
});
