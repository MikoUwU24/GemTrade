import type { CalendarEventsResponse } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";

const QUOTES_PATH = "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX";
const MARCH_ALL = "/calendar/events?from=2030-02-25&to=2030-04-07&scope=all";
const MARCH_HOLDINGS = "/calendar/events?from=2030-02-25&to=2030-04-07&scope=holdings";
const APRIL_ALL = "/calendar/events?from=2030-04-01&to=2030-05-12&scope=all";

const FPT_CHIP = "FPT · GDKHQ";
const DAYS_PER_WEEK = 7;
const SIGNED_OUT = route("GET", "/auth/me", () => problem("UNAUTHENTICATED"));
const NO_QUOTES = route("GET", QUOTES_PATH, () => ({ session: "closed", quotes: [] }));

const MARCH: CalendarEventsResponse = {
  events: [
    { date: "2030-03-11", kind: "ex_date", symbol: "FPT", title: "FPT giao dịch không hưởng quyền cổ tức 1.000 đ/cp", detail: { cashPerShare: 1000 } },
    { date: "2030-03-14", kind: "holiday", symbol: null, title: "Nghỉ lễ", detail: {} },
  ],
};
const HELD_ONLY: CalendarEventsResponse = {
  events: [{ date: "2030-03-20", kind: "cw_last_trading", symbol: "CFPT2401", title: "CFPT2401 giao dịch cuối cùng", detail: {} }],
};

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CalendarPage (/calendar, F-24)", () => {
  it("places events on their day cell, shades holidays and links chips to the symbol", async () => {
    renderApp("/calendar?month=2030-03", [
      SIGNED_OUT,
      NO_QUOTES,
      route("GET", MARCH_ALL, () => MARCH),
    ]);

    const chip = await screen.findByRole("link", { name: FPT_CHIP });
    expect(chip.getAttribute("href")).toBe("/symbol/FPT");
    expect(chip.getAttribute("title")).toBe("FPT giao dịch không hưởng quyền cổ tức 1.000 đ/cp");
    expect(within(screen.getByRole("gridcell", { name: "11/03/2030" })).getByText(FPT_CHIP)).toBeTruthy();
    expect(within(screen.getByRole("gridcell", { name: "14/03/2030" })).getByText("Nghỉ lễ")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Tháng 3/2030" })).toBeTruthy();
  });

  it("hides watchlist/holdings scopes when signed out", async () => {
    renderApp("/calendar?month=2030-03", [
      SIGNED_OUT,
      NO_QUOTES,
      route("GET", MARCH_ALL, () => MARCH),
    ]);

    await screen.findByRole("link", { name: FPT_CHIP });
    expect(screen.queryByRole("tab", { name: "Danh mục" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Watchlist" })).toBeNull();
  });

  it("switches to holdings scope when signed in and pages to the next month", async () => {
    const { send } = renderApp("/calendar?month=2030-03", [
      route("GET", "/auth/me", () => SAMPLE_ME),
      NO_QUOTES,
      route("GET", MARCH_ALL, () => MARCH),
      route("GET", MARCH_HOLDINGS, () => HELD_ONLY),
      route("GET", APRIL_ALL, () => ({ events: [] })),
    ]);

    fireEvent.click(await screen.findByRole("tab", { name: "Danh mục" }));
    expect(await screen.findByRole("link", { name: "CFPT2401 · GD cuối CW" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: FPT_CHIP })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Tất cả" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tháng sau" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("GET", APRIL_ALL));
    expect(await screen.findByText("Không có sự kiện nào trong khoảng này.")).toBeTruthy();
  });

});

describe("CalendarPage week view", () => {
  it("shows the seven days of the requested week", async () => {
    renderApp("/calendar?view=week&week=2030-03-11", [
      SIGNED_OUT,
      NO_QUOTES,
      route("GET", "/calendar/events?from=2030-03-11&to=2030-03-17&scope=all", () => MARCH),
    ]);

    expect(await screen.findByRole("link", { name: FPT_CHIP })).toBeTruthy();
    expect(screen.getAllByRole("gridcell")).toHaveLength(DAYS_PER_WEEK);
    expect(screen.getByRole("heading", { name: "Tuần 11/03 – 17/03/2030" })).toBeTruthy();
  });
});
