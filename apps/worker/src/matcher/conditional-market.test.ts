import { describe, expect, it } from "vitest";

import { conditionalMarketOf } from "./matcher.js";

describe("conditionalMarketOf", () => {
  it.each([
    ["future on HNX routes to DERIVATIVES", { kind: "future", exchange: "HNX" }, "DERIVATIVES"],
    ["INDEX exchange returns null", { kind: "index", exchange: "INDEX" }, null],
    ["HOSE stock returns HOSE", { kind: "stock", exchange: "HOSE" }, "HOSE"],
    ["HNX etf returns HNX", { kind: "etf", exchange: "HNX" }, "HNX"],
    ["HOSE cw returns HOSE", { kind: "cw", exchange: "HOSE" }, "HOSE"],
  ] as const)("%s", (_label, instrument, expected) => {
    expect(conditionalMarketOf(instrument)).toBe(expected);
  });
});
