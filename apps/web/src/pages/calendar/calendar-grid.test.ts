import type { CalendarEvent } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { groupEventsByDate, monthGrid, shiftMonth, weekDays, weekOf } from "./calendar-grid";

const DAYS_PER_WEEK = 7;
const PREVIOUS = -1;
const MONTH_GRID_WEEKS = 6;
const FRIDAY_INDEX = 4;
const EX_DATE = "2030-03-11";

describe("monthGrid", () => {
  it("covers 2030-03 from Monday 2030-02-25 to Sunday 2030-04-07 in whole weeks", () => {
    const grid = monthGrid("2030-03");

    expect(grid.from).toBe("2030-02-25");
    expect(grid.to).toBe("2030-04-07");
    expect(grid.weeks).toHaveLength(MONTH_GRID_WEEKS);
    expect(grid.weeks.every((week) => week.length === DAYS_PER_WEEK)).toBe(true);
    expect(grid.weeks[0]?.[0]).toEqual({ date: "2030-02-25", day: 25, inMonth: false });
    expect(grid.weeks[0]?.[FRIDAY_INDEX]).toEqual({ date: "2030-03-01", day: 1, inMonth: true });
  });

  it("starts on the 1st when the month begins on a Monday (2027-03)", () => {
    expect(monthGrid("2027-03").from).toBe("2027-03-01");
  });
});

describe("week view helpers", () => {
  it("weekOf finds the Monday; weekDays lists the 7 dates", () => {
    expect(weekOf("2030-03-16")).toBe(EX_DATE);
    expect(weekOf(EX_DATE)).toBe(EX_DATE);
    expect(weekDays(EX_DATE).map((cell) => cell.date)).toEqual([
      EX_DATE, "2030-03-12", "2030-03-13", "2030-03-14", "2030-03-15", "2030-03-16", "2030-03-17",
    ]);
  });

  it("shiftMonth crosses year boundaries", () => {
    expect(shiftMonth("2030-01", PREVIOUS)).toBe("2029-12");
    expect(shiftMonth("2030-12", 1)).toBe("2031-01");
  });
});

describe("groupEventsByDate", () => {
  it("places each event on its own date", () => {
    const events: CalendarEvent[] = [
      { date: EX_DATE, kind: "ex_date", symbol: "FPT", title: "FPT", detail: {} },
      { date: "2030-03-14", kind: "holiday", symbol: null, title: "Nghỉ lễ", detail: {} },
      { date: EX_DATE, kind: "cw_last_trading", symbol: "CFPT", title: "CFPT", detail: {} },
    ];

    const grouped = groupEventsByDate(events);

    expect(grouped.get(EX_DATE)?.map((event) => event.symbol)).toEqual(["FPT", "CFPT"]);
    expect(grouped.get("2030-03-14")?.[0]?.kind).toBe("holiday");
    expect(grouped.get("2030-03-12")).toBeUndefined();
  });
});
