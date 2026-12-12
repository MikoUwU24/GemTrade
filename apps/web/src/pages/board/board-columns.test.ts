import { DEFAULT_BOARD_COLUMNS } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { ALL_BOARD_COLUMNS, visibleColumns } from "./board-columns";

describe("visibleColumns (F-28, spec §6.2)", () => {
  it("shows every column, foreign net included, when nothing is saved", () => {
    expect(visibleColumns(null)).toEqual(ALL_BOARD_COLUMNS);
    expect(visibleColumns(null)).toContain("foreignNet");
    expect(visibleColumns(DEFAULT_BOARD_COLUMNS)).toEqual(ALL_BOARD_COLUMNS);
  });

  it("follows the saved order, drops hidden columns and appends columns added later", () => {
    expect(visibleColumns({ order: ["symbol", "volume", "price"], hidden: ["price", "ceil"] }).slice(0, ["symbol", "volume", "floor"].length)).toEqual(["symbol", "volume", "floor"]);
  });

  it("keeps symbol first even if stored data says otherwise", () => {
    expect(visibleColumns({ order: ["price", "symbol"], hidden: [] })[0]).toBe("symbol");
  });
});
