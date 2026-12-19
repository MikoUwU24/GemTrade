import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { barFillCap, buildRuleSet, type MatchBar, matchOrderInBand, type PendingUsOrder, type PriceBand } from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(resolve(CONTRACTS_DIR, "market-rules/seed.json"), "utf8")));
const rules = buildRuleSet(seed, "2031-03-03");
const TSE = rules.intl.tse.rules;
const XETRA = rules.intl.xetra.rules;

// 7203.T band from a 2 500 ¥ close: 2 000–3 000 ¥ (tenths of a yen).
const BAND: PriceBand = { ceiling: 30_000, floor: 20_000 };
const PLACED_10_07_JST = new Date("2031-03-03T01:07:00.000Z");
const BAR_10_15_JST = new Date("2031-03-03T01:15:00.000Z");
const ROOMY_VOLUME = 100_000;
const RUNS = 1_000;
const XETRA_BAR_VOLUME = 5_000;
const XETRA_BAR_CAP = 500;

function bar(overrides: Partial<MatchBar>): MatchBar {
  return { start: BAR_10_15_JST, open: 29_000, high: 29_500, low: 28_500, volume: ROOMY_VOLUME, feed: "sip", ...overrides };
}

function order(overrides: Partial<PendingUsOrder>): PendingUsOrder {
  return { side: "buy", type: "LO", quantity: 100, filledQuantity: 0, limitPrice: 30_000, placedAt: PLACED_10_07_JST, ...overrides };
}

describe("TSE matching with the daily band (D9, BR-184, BR-186)", () => {
  it("RFE4: a buy LO at the ceiling does not fill on a bar whose high reaches the ceiling", () => {
    expect(matchOrderInBand(order({}), bar({ low: 29_000, high: 30_000 }), { rules: TSE, band: BAND })).toBeNull();
  });

  it("a buy LO at the ceiling fills at the ceiling when the bar stays below it", () => {
    expect(matchOrderInBand(order({}), bar({ low: 29_000, high: 29_990 }), { rules: TSE, band: BAND })).toEqual({ quantity: 100, price: 30_000 });
  });

  it("a sell LO at the floor does not fill on a bar whose low reaches the floor", () => {
    const sell = order({ side: "sell", limitPrice: 20_000 });
    expect(matchOrderInBand(sell, bar({ low: 20_000, high: 21_000 }), { rules: TSE, band: BAND })).toBeNull();
  });

  it("a MKT buy slipped above the ceiling is clamped to 3 000 ¥", () => {
    const mkt = order({ type: "MKT", limitPrice: null });
    expect(matchOrderInBand(mkt, bar({ open: 29_980, low: 29_900, high: 29_990 }), { rules: TSE, band: BAND })).toEqual({ quantity: 100, price: 30_000 });
  });

  it("caps an XETRA fill at 10 % of a 5 000-share 15-minute bar", () => {
    expect(barFillCap({ volume: XETRA_BAR_VOLUME, feed: "sip" }, XETRA)).toBe(XETRA_BAR_CAP);
  });

  it("a fill inside a band is always within [floor, ceiling]", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"buy" | "sell">("buy", "sell"),
        fc.integer({ min: 15_000, max: 35_000 }),
        (side, open) => {
          const fill = matchOrderInBand(order({ side, type: "MKT", limitPrice: null }), bar({ open }), { rules: TSE, band: BAND });
          return fill === null || (fill.price >= BAND.floor && fill.price <= BAND.ceiling);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
