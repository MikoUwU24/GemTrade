import { describe, expect, it } from "vitest";

import { marketBoardQuerySchema, marketOverviewResponseSchema, PERIOD_KEYS } from "./market-pages.js";

const SECOND_PAGE = 2;

const EMPTY_OVERVIEW = {
  market: "lse",
  sessionDate: null,
  inSession: false,
  degraded: false,
  index: null,
  breadth: { up: 0, down: 0, unchanged: 0, limitUp: null, limitDown: null },
  movers: { gainers: [], losers: [], value: [] },
  heatmap: [],
};

describe("market page contracts (BR-200)", () => {
  it("accepts an overview without an index or prices", () => {
    expect(marketOverviewResponseSchema.parse(EMPTY_OVERVIEW)).toEqual(EMPTY_OVERVIEW);
  });

  it("requires every period key in the returns", () => {
    const returns = Object.fromEntries(PERIOD_KEYS.map((key) => [key, null]));
    const index = { symbol: "FTSE.L", close: 812_345, priceScale: 2, returns };
    expect(marketOverviewResponseSchema.safeParse({ ...EMPTY_OVERVIEW, index }).success).toBe(true);
    expect(
      marketOverviewResponseSchema.safeParse({ ...EMPTY_OVERVIEW, index: { ...index, returns: { "1D": 1 } } }).success,
    ).toBe(false);
  });

  it("defaults the board query and rejects page 0", () => {
    expect(marketBoardQuerySchema.parse({})).toEqual({ sort: "symbol", dir: "asc", page: 1 });
    expect(marketBoardQuerySchema.safeParse({ page: "0" }).success).toBe(false);
    expect(marketBoardQuerySchema.parse({ page: "2" }).page).toBe(SECOND_PAGE);
  });
});
