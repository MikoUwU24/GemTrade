import type { Quote } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { arrangeSymbols, nextSort } from "../pages/board/board-sort";
import { countBreadth } from "./breadth";
import { limitPosition } from "./limit-position";
import { topMovers } from "./movers";
import { layoutTreemap } from "./treemap";
import { lastSessionCloses } from "./use-intraday";

const LIMITS = { ref: 100, ceil: 107, floor: 93 };

function quoteOf(sym: string, px: number, vol = 1): Quote {
  return {
    v: 1, sym, ts: 0, px, ...LIMITS, open: 0, high: 0, low: 0,
    chg: px - LIMITS.ref, chgPct: px - LIMITS.ref, vol, bid: [], ask: [], session: "CONT",
  };
}

const UP_PX = 102;
const DOWN_PX = 95;
const SMALL_VOLUME = 10;
const LARGE_VOLUME = 500;
const RAIL_POSITIONS = { floor: 0, ref: 50, ceil: 100 };
const TOP_COUNT = 2;
const MORE_THAN_AVAILABLE = 10;
const HEAVY_WEIGHT = 3;
const SECOND_CLOSE = 2;
const LAST_CLOSE = 3;

const QUOTES = [
  quoteOf("UP", UP_PX, SMALL_VOLUME),
  quoteOf("CEIL", LIMITS.ceil),
  quoteOf("DOWN", DOWN_PX, LARGE_VOLUME),
  quoteOf("FLAT", LIMITS.ref, 0),
];

describe("limitPosition", () => {
  it("maps floor, reference and ceiling onto the rail", () => {
    const positions = {
      floor: limitPosition(LIMITS.floor, LIMITS),
      ref: limitPosition(LIMITS.ref, LIMITS),
      ceil: limitPosition(LIMITS.ceil, LIMITS),
    };
    expect(positions).toEqual(RAIL_POSITIONS);
  });

  it("has no position for instruments without a daily band", () => {
    expect(limitPosition(LIMITS.ref, { ref: LIMITS.ref, ceil: 0, floor: 0 })).toBeNull();
  });
});

describe("market aggregates", () => {
  it("counts each exchange state once", () => {
    expect(countBreadth(QUOTES)).toEqual({ ceil: 1, up: 1, ref: 1, down: 1, floor: 0 });
  });

  it("ranks movers and leaves out untraded instruments", () => {
    expect(topMovers(QUOTES, "gainers", TOP_COUNT).map((quote) => quote.sym)).toEqual(["CEIL", "UP"]);
    expect(topMovers(QUOTES, "value", MORE_THAN_AVAILABLE).map((quote) => quote.sym)).toEqual(["DOWN", "UP", "CEIL"]);
  });
});

describe("layoutTreemap", () => {
  it("fills the area in proportion to weight", () => {
    const size = { width: 200, height: 100 };
    const tiles = layoutTreemap([{ key: "a", weight: HEAVY_WEIGHT }, { key: "b", weight: 1 }, { key: "zero", weight: 0 }], size);
    const areas = Object.fromEntries(tiles.map((tile) => [tile.key, Math.round(tile.width * tile.height)]));
    expect(areas).toEqual({ a: 15_000, b: 5000 });
  });

  it("is empty before the container is measured", () => {
    expect(layoutTreemap([{ key: "a", weight: 1 }], { width: 0, height: 0 })).toEqual([]);
  });
});

describe("board sort", () => {
  it("cycles a column and returns to the server order", () => {
    const first = nextSort(null, "percent");
    const second = nextSort(first, "percent");
    expect([first?.direction, second?.direction, nextSort(second, "percent")]).toEqual(["desc", "asc", null]);
  });

  it("sorts and filters by state without touching the input", () => {
    expect(arrangeSymbols(QUOTES, { key: "percent", direction: "asc" }, null)).toEqual(["DOWN", "FLAT", "UP", "CEIL"]);
    expect(arrangeSymbols(QUOTES, null, "ceil")).toEqual(["CEIL"]);
    expect(QUOTES[0]?.sym).toBe("UP");
  });
});

it("keeps only the latest session's closes", () => {
  const bar = (time: number, close: number) => ({ time: String(time), open: 1, high: 1, low: 1, close, volume: 1 });
  const bars = [
    bar(Date.parse("2026-12-02T07:00:00Z"), 1),
    bar(Date.parse("2026-12-03T02:00:00Z"), SECOND_CLOSE),
    bar(Date.parse("2026-12-03T07:00:00Z"), LAST_CLOSE),
  ];
  expect(lastSessionCloses({ bars })).toEqual([SECOND_CLOSE, LAST_CLOSE]);
});

it("keeps only the latest session's closes in America/New_York across the 2027-03-14 DST change", () => {
  const bar = (time: number, close: number) => ({ time: String(time), open: 1, high: 1, low: 1, close, volume: 1 });
  const bars = [
    bar(Date.parse("2027-03-15T03:59:00Z"), 1), // 2027-03-14 23:59 EDT
    bar(Date.parse("2027-03-15T04:01:00Z"), SECOND_CLOSE), // 2027-03-15 00:01 EDT
    bar(Date.parse("2027-03-15T19:00:00Z"), LAST_CLOSE), // 2027-03-15 15:00 EDT
  ];
  expect(lastSessionCloses({ bars }, "America/New_York")).toEqual([SECOND_CLOSE, LAST_CLOSE]);
});
