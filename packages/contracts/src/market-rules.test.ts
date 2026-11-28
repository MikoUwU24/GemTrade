import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { marketRulesSeedSchema, tickTableSchema } from "./market-rules.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_PATH = resolve(HERE, "../market-rules/seed.json");

describe("marketRulesSeedSchema", () => {
  it("seed.json parses and covers every S5 scope once", () => {
    const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
    expect(seed.map((record) => record.scope).sort()).toEqual([
      "CW",
      "FEES",
      "HNX",
      "HOSE",
      "MATCHING",
      "UPCOM",
    ]);
    expect(new Set(seed.map((record) => record.effectiveFrom))).toEqual(new Set(["2000-01-01"]));
  });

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
