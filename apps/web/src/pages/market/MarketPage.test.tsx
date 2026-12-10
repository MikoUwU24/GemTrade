import type { Quote } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route } from "../../auth/test-utils";

const INDEX_QUOTES = "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX";
const PRICE = 50_000;
const LIQUID_VOLUME = 40_000; // 2 tỷ đ
const THIN_VOLUME = 1_000; // 50 triệu đ
const SPIKE_RATIO = 2.5;
const SPIKE_VOLUME = 2_500;
const AVERAGE_VOLUME = 1_000;
const MARK = 60;

function quoteOf(sym: string, vol: number, chgPct: number): Quote {
  return { v: 1, sym, ts: 0, px: PRICE, ref: PRICE, ceil: PRICE, floor: PRICE, open: PRICE, high: PRICE, low: PRICE, chg: 0, chgPct, vol, bid: [], ask: [], session: "CONT" };
}

const SMALL_GAIN = 1;
const BIG_GAIN = 5;
const QUOTES = [quoteOf("LIQ", LIQUID_VOLUME, SMALL_GAIN), quoteOf("THIN", THIN_VOLUME, BIG_GAIN)];

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MarketPage (/market, F-22)", () => {
  it("ranks only symbols traded for at least 1 tỷ đ and lists volume spikes", async () => {
    renderApp("/market", [
      route("GET", "/auth/me", () => problem("UNAUTHENTICATED")),
      route("GET", INDEX_QUOTES, () => ({ session: "closed", quotes: [] })),
      route("GET", "/quotes?group=HOSE", () => ({ session: "CONT", quotes: QUOTES })),
      route("GET", "/market/meta?group=HOSE", () => ({ symbols: [{ symbol: "LIQ", industry: "Công nghệ", issueShares: 1_000_000 }] })),
      route("GET", "/market/volume-spikes?group=HOSE", () => ({
        asOfMark: MARK,
        spikes: [{ symbol: "LIQ", ratio: SPIKE_RATIO, volume: SPIKE_VOLUME, averageVolume: AVERAGE_VOLUME }],
      })),
    ]);

    const rankings = await screen.findByRole("region", { name: "Cổ phiếu nổi bật" });
    expect(await within(rankings).findByText("LIQ")).toBeTruthy();
    expect(within(rankings).queryByText("THIN")).toBeNull();
    expect(screen.getByRole("tab", { name: "VN30" })).toBeTruthy();

    fireEvent.click(within(rankings).getByRole("tab", { name: "KL đột biến" }));
    expect(await within(rankings).findByText("2,5×")).toBeTruthy();
  });
});
