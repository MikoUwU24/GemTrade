import { describe, expect, it } from "vitest";

import { type BasketRow, breadth, changePctOf, sectorHeatmap, topMovers } from "./market-basket.js";

const JPY_FLOOR = 100_000_000;
const PREVIOUS = 100;
const UP_SMALL = 110;
const UP_MEDIUM = 120;
const UP_LARGE = 130;
const DOWN_SMALL = 95;
const DOWN_LARGE = 80;
const MANY = 10;

const LOW_VALUE = 10;
const MID_VALUE = 30;
const HIGH_VALUE = 100;

function row(symbol: string, overrides: Partial<BasketRow> = {}): BasketRow {
  return {
    symbol,
    sector: "Tech",
    price: UP_SMALL,
    previousClose: PREVIOUS,
    tradedValueMinor: JPY_FLOOR,
    limit: null,
    ...overrides,
  };
}

const UNPRICED = row("MT.PA", { price: null, previousClose: null, tradedValueMinor: null });
const symbolsOf = (rows: readonly BasketRow[]) => rows.map((entry) => entry.symbol);

describe("changePctOf", () => {
  it.each([
    { price: 103, previousClose: 99, expected: 4.04 },
    { price: null, previousClose: 99, expected: null },
    { price: 103, previousClose: null, expected: null },
    { price: 103, previousClose: 0, expected: null },
  ])("$price against $previousClose is $expected", ({ price, previousClose, expected }) => {
    expect(changePctOf({ price, previousClose })).toBe(expected);
  });
});

describe("topMovers (RFS5, BR-202)", () => {
  it("drops gainers and losers below the floor but keeps them in the value list", () => {
    const thin = row("THIN.T", { price: UP_LARGE, tradedValueMinor: JPY_FLOOR - 1 });
    const rows = [thin, row("FLOOR.T"), row("DOWN.T", { price: DOWN_SMALL })];
    const movers = topMovers(rows, { minValueMinor: JPY_FLOOR, count: MANY });
    expect(symbolsOf(movers.gainers)).toEqual(["FLOOR.T"]);
    expect(symbolsOf(movers.losers)).toEqual(["DOWN.T"]);
    expect(symbolsOf(movers.value)).toEqual(["DOWN.T", "FLOOR.T", "THIN.T"]);
  });

  it("orders by change, breaks ties by symbol, leaves out unchanged rows and respects the count", () => {
    const rows = [
      row("B.T"),
      row("A.T"),
      row("C.T", { price: UP_MEDIUM }),
      row("FLAT.T", { price: PREVIOUS }),
      row("D.T", { price: DOWN_SMALL }),
      row("E.T", { price: DOWN_LARGE }),
      UNPRICED,
    ];
    const all = topMovers(rows, { minValueMinor: 1, count: MANY });
    expect(symbolsOf(all.gainers)).toEqual(["C.T", "A.T", "B.T"]);
    expect(symbolsOf(all.losers)).toEqual(["E.T", "D.T"]);
    expect(symbolsOf(all.value)).not.toContain("MT.PA");
    const single = topMovers(rows, { minValueMinor: 1, count: 1 });
    expect([single.gainers, single.losers, single.value].map(symbolsOf)).toEqual([["C.T"], ["E.T"], ["A.T"]]);
  });

  it("sorts the value list by traded value, highest first", () => {
    const rows = [
      row("LOW.T", { tradedValueMinor: LOW_VALUE }),
      row("HIGH.T", { tradedValueMinor: HIGH_VALUE }),
      row("MID.T", { tradedValueMinor: MID_VALUE }),
    ];
    expect(symbolsOf(topMovers(rows, { minValueMinor: 1, count: MANY }).value)).toEqual(["HIGH.T", "MID.T", "LOW.T"]);
  });
});

describe("breadth (RFS6, BR-206)", () => {
  const rows = [
    row("UP.T", { limit: "up" }),
    row("UP2.T"),
    row("DOWN.T", { price: DOWN_SMALL, limit: "down" }),
    row("FLAT.T", { price: PREVIOUS }),
    row("NEW.T", { previousClose: null }),
    UNPRICED,
  ];

  it("counts only symbols with a price and a previous close", () => {
    expect(breadth(rows, { withLimits: true })).toEqual({ up: 2, down: 1, unchanged: 1, limitUp: 1, limitDown: 1 });
  });

  it("leaves the limit counts out on markets without price limits", () => {
    expect(breadth(rows, { withLimits: false })).toMatchObject({ limitUp: null, limitDown: null });
  });
});

describe("sectorHeatmap (RFS6, BR-203)", () => {
  it("groups priced symbols by sector, largest traded value first", () => {
    const cells = sectorHeatmap([
      row("A.L", { tradedValueMinor: LOW_VALUE }),
      row("B.L", { tradedValueMinor: MID_VALUE }),
      row("C.L", { sector: "Banks", tradedValueMinor: HIGH_VALUE }),
      row("D.L", { sector: null, tradedValueMinor: 1 }),
      UNPRICED,
    ]);
    expect(cells.map(({ sector, tradedValueMinor, rows }) => ({ sector, tradedValueMinor, symbols: symbolsOf(rows) }))).toEqual([
      { sector: "Banks", tradedValueMinor: HIGH_VALUE, symbols: ["C.L"] },
      { sector: "Tech", tradedValueMinor: LOW_VALUE + MID_VALUE, symbols: ["B.L", "A.L"] },
      { sector: "Khác", tradedValueMinor: 1, symbols: ["D.L"] },
    ]);
  });

  it("leaves out symbols that did not trade: they would have no area", () => {
    expect(sectorHeatmap([row("A.L", { tradedValueMinor: 0 }), row("B.L", { tradedValueMinor: null })])).toEqual([]);
  });
});
