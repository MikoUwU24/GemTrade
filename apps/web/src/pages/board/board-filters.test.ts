import { describe, expect, it } from "vitest";

import { boardFilterOptions, visibleWindow } from "./board-filters";

const TOTAL_ROWS = 400;
const START_ROW = 50;
const END_ROW = 70;
const EXPECTED_FROM = 30;
const EXPECTED_TO = 90;
const HEAD_END = 5;
const HEAD_WINDOW_TO = 25;
const TAIL_START = 390;
const TAIL_END = 399;
const TAIL_WINDOW_FROM = 370;

describe("boardFilters and visibleWindow", () => {
  it("computes the buffered visible window clamped to [0, total - 1]", () => {
    expect(visibleWindow(START_ROW, END_ROW, TOTAL_ROWS)).toEqual([EXPECTED_FROM, EXPECTED_TO]);
    expect(visibleWindow(0, HEAD_END, TOTAL_ROWS)).toEqual([0, HEAD_WINDOW_TO]);
    expect(visibleWindow(TAIL_START, TAIL_END, TOTAL_ROWS)).toEqual([TAIL_WINDOW_FROM, TAIL_END]);
    expect(visibleWindow(0, 0, 0)).toEqual([0, -1]);
  });

  it("includes watchlist:<id> options only when watchlists are provided for a logged-in user", () => {
    const guestOptions = boardFilterOptions([]);
    expect(guestOptions.map((item) => item.value)).toEqual([
      "VN30",
      "HOSE",
      "HNX",
      "UPCOM",
      "FUT",
      "CW",
    ]);

    const userOptions = boardFilterOptions([{ id: "w1", name: "Công nghệ" }]);
    expect(userOptions.at(-1)).toEqual({ value: "watchlist:w1", label: "Công nghệ" });
  });
});
