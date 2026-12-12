import { expect, it } from "vitest";
import { peersResponseSchema, statementsResponseSchema } from "./fundamentals.js";

const statements = { symbol: "FPT", companyType: "normal", source: "Vietcap", rows: [] };
const metrics = { pe: null, pb: null, roe: null, revenueGrowthYoy: null, profitGrowthYoy: null };

it("supports explicit reasons for unavailable peer medians", () => {
  const peers = {
    symbol: "FPT", industry: "Công nghệ", source: "Vietcap", asOf: "2026-12-11",
    period: "TTM", peers: [], median: metrics, medianReason: "fewer_than_5", reason: null,
  };
  expect(peersResponseSchema.parse(peers)).toEqual(peers);
  expect(peersResponseSchema.safeParse({ ...peers, medianReason: "missing" }).success).toBe(false);
});

const LAST_QUARTER = 4;
it.each([
  ["year", 0, true], ["year", 1, false], ["quarter", 0, false],
  ["quarter", 1, true], ["quarter", LAST_QUARTER, true], ["quarter", LAST_QUARTER + 1, false],
] as const)("validates period %s and fiscal quarter %i", (period, fiscalQuarter, valid) => {
  const periods = [{ fiscalYear: 2026, fiscalQuarter, publicDate: "2026-12-11" }];
  expect(statementsResponseSchema.safeParse({ ...statements, period, periods }).success).toBe(valid);
});
