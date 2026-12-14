import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  buildRuleSet,
  isUnseenEligibleBar,
  type MatchBar,
  matchInternationalOrder,
  type PendingUsOrder,
  US_BAR_DURATION_MS,
  usBarEnd,
} from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const seed = marketRulesSeedSchema.parse(
  JSON.parse(readFileSync(resolve(CONTRACTS_DIR, "market-rules/seed.json"), "utf8")),
);
const rules = buildRuleSet(seed, "2030-01-07");

const PLACED_09_59_ET = new Date("2030-01-07T14:59:00.000Z");
const START_10_00_ET = new Date("2030-01-07T15:00:00.000Z");
const START_10_11_ET = new Date("2030-01-07T15:11:00.000Z");
const END_10_12_ET = new Date("2030-01-07T15:12:00.000Z");
const END_10_15_ET = new Date("2030-01-07T15:15:00.000Z");
const START_10_15_ET = END_10_15_ET;
const ONE_MINUTE_MS = 60_000;
const FIFTEEN_MINUTES_MS = 900_000;
const LIMIT = 20_000;
const QUANTITY = 10;
const VOLUME = 10_000;

const order = (matchedThrough: Date | null): PendingUsOrder => ({
  side: "buy",
  type: "LO",
  quantity: QUANTITY,
  filledQuantity: 0,
  limitPrice: LIMIT,
  placedAt: PLACED_09_59_ET,
  matchedThrough,
});

const bar = (start: Date, feed: MatchBar["feed"]): MatchBar => ({
  start,
  open: LIMIT,
  high: LIMIT,
  low: LIMIT,
  volume: VOLUME,
  feed,
});

describe("US bar watermark (I4)", () => {
  it("knows the length of each feed's bar", () => {
    expect(US_BAR_DURATION_MS).toEqual({ iex: ONE_MINUTE_MS, sip: FIFTEEN_MINUTES_MS });
    expect(usBarEnd(bar(START_10_11_ET, "iex"))).toEqual(END_10_12_ET);
    expect(usBarEnd(bar(START_10_00_ET, "sip"))).toEqual(END_10_15_ET);
  });

  it("rejects a 15m bar that overlaps 1m bars the order already considered (realtime -> delayed)", () => {
    expect(isUnseenEligibleBar(order(END_10_12_ET), bar(START_10_00_ET, "sip"))).toBe(false);
    expect(matchInternationalOrder(order(END_10_12_ET), bar(START_10_00_ET, "sip"), rules.us)).toBeNull();
    expect(isUnseenEligibleBar(order(END_10_12_ET), bar(START_10_15_ET, "sip"))).toBe(true);
  });

  it("rejects 1m bars inside a 15m bar already considered (delayed -> realtime) and accepts the first bar at the watermark", () => {
    expect(isUnseenEligibleBar(order(END_10_15_ET), bar(START_10_11_ET, "iex"))).toBe(false);
    expect(isUnseenEligibleBar(order(END_10_15_ET), bar(START_10_15_ET, "iex"))).toBe(true);
    expect(matchInternationalOrder(order(END_10_15_ET), bar(START_10_15_ET, "iex"), rules.us)).toEqual({
      quantity: QUANTITY,
      price: LIMIT,
    });
  });

  it("without a watermark only BR-182 applies", () => {
    expect(isUnseenEligibleBar(order(null), bar(START_10_00_ET, "sip"))).toBe(true);
    expect(isUnseenEligibleBar({ placedAt: START_10_11_ET }, bar(START_10_00_ET, "sip"))).toBe(false);
  });
});
