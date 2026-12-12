import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { route } from "../../../auth/test-utils";
import { ForeignTab } from "./ForeignTab";
import { renderWithApi } from "./test-render";

const DAY = { symbol: "FPT", buyVolume: 1000, buyValue: 50_000_000_000, sellVolume: 500, sellValue: 20_000_000_000, netVolume: 500, netValue: 30_000_000_000, roomRemaining: 120_000_000 };
const HISTORY = {
  symbol: "FPT",
  intraday: { ...DAY, ts: 1, netValue: -2_500_000_000, roomRemaining: 119_500_000 },
  days: [
    { ...DAY, date: "2030-03-07" },
    { ...DAY, date: "2030-03-06", netValue: -1_000_000_000 },
  ],
};

afterEach(cleanup);

describe("ForeignTab (F-23, BR-125)", () => {
  it("shows today's flow with room remaining and one bar per session", async () => {
    renderWithApi(<ForeignTab symbol="FPT" />, [route("GET", "/market/foreign/FPT?days=30", () => HISTORY)]);
    expect(await screen.findByText("Room còn lại")).toBeTruthy();
    expect(screen.getByText("119.500.000")).toBeTruthy();
    const chart = screen.getByRole("img");
    expect(chart.getAttribute("aria-label")).toBe("Giá trị ròng khối ngoại 2 phiên: 1 phiên mua ròng, 1 phiên bán ròng, tổng 29 tỷ");
    expect(chart.querySelectorAll("rect")).toHaveLength(HISTORY.days.length);
    expect(screen.getByText("07/03")).toBeTruthy();
  });

  it("says when there is no foreign data", async () => {
    renderWithApi(<ForeignTab symbol="FPT" />, [route("GET", "/market/foreign/FPT?days=30", () => ({ symbol: "FPT", intraday: null, days: [] }))]);
    expect(await screen.findByText("Chưa có dữ liệu khối ngoại cho mã này.")).toBeTruthy();
  });
});
