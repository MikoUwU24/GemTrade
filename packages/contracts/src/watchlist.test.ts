import { describe, expect, it } from "vitest";

import {
  MAX_WATCHLIST_SYMBOLS,
  MAX_WATCHLISTS,
  watchlistSchema,
  watchlistWriteSchema,
} from "./watchlist.js";

const EXPECTED_MAX_WATCHLISTS = 10;
const EXPECTED_MAX_SYMBOLS = 100;
const OVERSIZED_NAME_LENGTH = 51;

const symbols = (count: number): string[] => Array.from({ length: count }, (_, index) => `S${index}`);

describe("watchlist limits", () => {
  it("pins the business limits", () => {
    expect(MAX_WATCHLISTS).toBe(EXPECTED_MAX_WATCHLISTS);
    expect(MAX_WATCHLIST_SYMBOLS).toBe(EXPECTED_MAX_SYMBOLS);
  });
});

describe("watchlistWriteSchema", () => {
  it("accepts exactly the maximum number of symbols", () => {
    const body = { name: "Main", symbols: symbols(MAX_WATCHLIST_SYMBOLS) };
    expect(watchlistWriteSchema.safeParse(body).success).toBe(true);
  });

  it("rejects one symbol over the maximum", () => {
    const body = { name: "Main", symbols: symbols(MAX_WATCHLIST_SYMBOLS + 1) };
    expect(watchlistWriteSchema.safeParse(body).success).toBe(false);
  });

  it("rejects duplicate symbols", () => {
    expect(watchlistWriteSchema.safeParse({ name: "Main", symbols: ["FPT", "FPT"] }).success).toBe(
      false,
    );
  });

  it("rejects an empty name and a 51 character name", () => {
    expect(watchlistWriteSchema.safeParse({ name: "", symbols: [] }).success).toBe(false);
    expect(watchlistWriteSchema.safeParse({ name: "x".repeat(OVERSIZED_NAME_LENGTH), symbols: [] }).success).toBe(
      false,
    );
  });

  it("uppercases symbols", () => {
    expect(watchlistWriteSchema.parse({ name: "Main", symbols: ["fpt"] }).symbols).toEqual([
      "FPT",
    ]);
  });
});

describe("watchlistSchema", () => {
  it("parses a watchlist with tradable flags", () => {
    const watchlist = {
      id: "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a11",
      name: "Main",
      version: 1,
      items: [{ symbol: "FPT", position: 0, tradable: true }],
    };
    expect(watchlistSchema.parse(watchlist)).toEqual(watchlist);
  });
});
