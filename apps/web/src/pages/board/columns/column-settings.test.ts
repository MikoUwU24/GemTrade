import { DEFAULT_BOARD_COLUMNS } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { normalizeColumns, parseStoredColumns, reduceColumns } from "./column-settings";

const START = DEFAULT_BOARD_COLUMNS;

describe("board column settings (F-28, spec §6.2, RF11)", () => {
  it("never moves or hides symbol, and nothing moves above it", () => {
    expect(reduceColumns(START, { type: "toggle", id: "symbol" })).toBe(START);
    expect(reduceColumns(START, { type: "moveDown", id: "symbol" })).toBe(START);
    expect(reduceColumns(START, { type: "moveUp", id: "symbol" })).toBe(START);
    expect(reduceColumns(START, { type: "moveUp", id: "ceil" }).order[0]).toBe("symbol");
  });

  it("moves a column up and down, toggles visibility and resets", () => {
    const down = reduceColumns(START, { type: "moveDown", id: "ceil" });
    expect(down.order.slice(0, ["symbol", "floor", "ceil"].length)).toEqual(["symbol", "floor", "ceil"]);
    expect(reduceColumns(down, { type: "moveUp", id: "ceil" }).order).toEqual(START.order);
    const last = START.order.at(-1) ?? "symbol";
    expect(reduceColumns(START, { type: "moveDown", id: last })).toBe(START);
    const hidden = reduceColumns(START, { type: "toggle", id: "volume" });
    expect(hidden.hidden).toEqual(["volume"]);
    expect(reduceColumns(hidden, { type: "toggle", id: "volume" }).hidden).toEqual([]);
    expect(reduceColumns(hidden, { type: "reset" })).toEqual(START);
  });

  it("normalizes stored settings to a full order and refuses malformed storage", () => {
    expect(normalizeColumns({ order: ["symbol", "volume"], hidden: [] }).order).toHaveLength(START.order.length);
    expect(normalizeColumns(null)).toEqual(START);
    expect(parseStoredColumns("{not json")).toBeNull();
    expect(parseStoredColumns(JSON.stringify({ order: ["price", "symbol"], hidden: [] }))).toBeNull();
    expect(parseStoredColumns(JSON.stringify({ order: ["symbol"], hidden: ["volume"] }))).toEqual({ order: ["symbol"], hidden: ["volume"] });
  });
});
