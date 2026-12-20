import type { InstrumentDetail, SymbolOverviewResponse, TradingInfo } from "@gemtrade/contracts";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp, route, SAMPLE_ME, type FakeRoute } from "../../../auth/test-utils";
import { NO_RETURNS, VODAFONE } from "../../market/market-page-fixtures";

const DETAIL: InstrumentDetail = {
  symbol: "VOD.L", exchange: "LSE", name: "Vodafone Group", kind: "stock", priceScale: 2, liveSymbol: "VOD.L",
  market: "lse", currency: "GBP", priceClass: "delayed",
};

const VOD_OVERVIEW: SymbolOverviewResponse = {
  symbol: "VOD.L",
  market: "lse",
  exchange: "LSE",
  sector: "Telecoms",
  currency: "GBP",
  priceScale: 2,
  sessionDate: "2026-12-18",
  inSession: false,
  sessionHours: {
    date: "2026-12-21", opensAt: "2026-12-21T08:00:00.000Z", closesAt: "2026-12-21T16:30:00.000Z", breakStartsAt: null, breakEndsAt: null,
  },
  returns: { ...NO_RETURNS, "1Y": 12.5 },
  stats: {
    high52w: 13_000, low52w: 9_000, dayHigh: 12_400, dayLow: 12_100, open: 12_150, previousClose: 12_000,
    volume: 1_500_000, avgVolume20: 2_000_000, avgTradedValue20Minor: 250_000_000,
    dividendYieldTtmPct: 3.619, lastSplit: { exDate: "2014-02-24", numerator: 6, denominator: 11 }, beta1y: null,
  },
  corporateActions: [
    { kind: "cash_dividend", exDate: "2026-11-19", paymentDate: null, cashPerShare: 192, cashPerShareScale: 2, ratioNumerator: null, ratioDenominator: null },
  ],
  peers: [{ ...VODAFONE, symbol: "BT-A.L", name: "BT" }],
};

const TOYOTA_INFO: TradingInfo = {
  symbol: "7203.T", contractSymbol: "7203.T", kind: "stock", exchange: "TSE", status: "listed", priceScale: 1,
  tradingDate: "2026-12-21", phase: "CONT", tradable: true, lastTradingDate: null, lotSize: 100,
  tickSizes: [{ minPrice: 10, tick: 10 }], limits: null, fees: null, futures: null,
  international: {
    market: "tse", currency: "JPY", priceDivisor: 10, buyFeeBps: 10, sellFeeBps: 10, buyTaxBps: 0, mktHoldBps: 0,
    refPrice: 28_340, band: { ceiling: 33_340, floor: 23_340 },
  },
};

/** The chart stays in its loading state: these tests read the blocks around it. */
const loadingBars = () => new Promise<never>(() => undefined);

function renderSymbol(symbol: string, routes: readonly FakeRoute[]) {
  return renderApp(`/symbol/${symbol}`, [
    route("GET", "/auth/me", () => SAMPLE_ME),
    route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
    ...routes,
  ], loadingBars);
}

async function factOf(region: string, label: string): Promise<string | null | undefined> {
  const panel = await screen.findByRole("region", { name: region });
  return within(panel).getByText(label).nextElementSibling?.textContent;
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("symbol overview blocks (BR-204…206)", () => {
  it("shows the LSE breadcrumb, computed figures, dividends, peers and the region's news", async () => {
    renderSymbol("VOD.L", [
      route("GET", "/instruments/VOD.L", () => DETAIL),
      route("GET", "/instruments/VOD.L/overview", () => VOD_OVERVIEW),
      route("GET", "/news?region=eu&symbol=VOD.L&limit=10", () => ({ items: [], nextCursor: null })),
      route("GET", "/news?region=eu&limit=10", () => ({ items: [], nextCursor: null })),
    ]);
    const stats = "Chỉ số chính";
    expect(await factOf(stats, "Beta 1 năm")).toBe("—");
    expect(await factOf(stats, "Tỷ suất cổ tức 12 tháng")).toBe("3,62%");
    expect(await factOf(stats, "Biên độ 52 tuần")).toBe("90,00 GBX – 130,00 GBX");
    expect(await factOf(stats, "Chia tách gần nhất")).toBe("6:11 (24/02/2014)");
    expect(await factOf("Thông tin giao dịch", "Giờ giao dịch")).toBe("08:00–16:30 (giờ sàn)");

    const trail = screen.getByRole("navigation", { name: "Vị trí" });
    expect((await within(trail).findByRole("link", { name: "LSE" })).getAttribute("href")).toBe("/market/eu/lse");
    expect(within(trail).getByText("Telecoms")).toBeTruthy();
    expect(screen.getByText(/0,0192/)).toBeTruthy();
    const peers = screen.getByRole("region", { name: "Cùng ngành" });
    expect(within(peers).getByRole("link", { name: "BT-A" }).getAttribute("href")).toBe("/symbol/BT-A.L");
    expect(await screen.findByText("Chưa có nguồn tin cho khu vực này")).toBeTruthy();
  });

  it("shows the TSE lunch break, lot and daily limits", async () => {
    renderSymbol("7203.T", [
      route("GET", "/instruments/7203.T", () => ({ ...DETAIL, symbol: "7203.T", liveSymbol: "7203.T", exchange: "TSE", market: "tse", currency: "JPY", priceScale: 1 })),
      route("GET", "/instruments/7203.T/overview", () => ({
        ...VOD_OVERVIEW, symbol: "7203.T", market: "tse", exchange: "TSE", currency: "JPY", priceScale: 1,
        sessionHours: {
          date: "2026-12-21", opensAt: "2026-12-21T00:00:00.000Z", closesAt: "2026-12-21T06:30:00.000Z",
          breakStartsAt: "2026-12-21T02:30:00.000Z", breakEndsAt: "2026-12-21T03:30:00.000Z",
        },
      })),
      route("GET", "/instruments/7203.T/trading-info", () => TOYOTA_INFO),
    ]);
    const trading = "Thông tin giao dịch";
    expect(await factOf(trading, "Giờ giao dịch")).toBe("09:00–15:30 (giờ sàn) · Nghỉ trưa 11:30–12:30");
    expect(await screen.findByText("100 cp")).toBeTruthy();
    expect(await factOf(trading, "Biên độ giá trong ngày")).toBe("2.334,0 ¥ – 3.334,0 ¥");
  });

});

describe("symbol overview of a VN symbol and of one without prices", () => {
  it("keeps the VN tabs and adds P/E from the latest report", async () => {
    const metrics = { pe: 18.24, pb: 4.5, roe: null, revenueGrowthYoy: null, profitGrowthYoy: null };
    renderSymbol("FPT", [
      route("GET", "/instruments/FPT", () => ({ symbol: "FPT", exchange: "HOSE", name: "FPT Corp", kind: "stock", priceScale: 0, liveSymbol: "FPT" })),
      route("GET", "/instruments/FPT/overview", () => ({
        ...VOD_OVERVIEW, symbol: "FPT", market: "vn", exchange: "HOSE", sector: null, currency: "VND", priceScale: 0,
        sessionHours: null, corporateActions: [], peers: [],
      })),
      route("GET", "/fundamentals/FPT/peers", () => ({
        symbol: "FPT", source: "Vietcap", industry: "CNTT", asOf: null, period: "Q3/2026",
        peers: [{ ...metrics, symbol: "FPT", self: true, period: "Q3/2026" }], median: metrics, medianReason: "fewer_than_5", reason: null,
      })),
    ]);
    expect(await screen.findByText("P/E")).toBeTruthy();
    expect(await factOf("Chỉ số chính", "P/E")).toBe("18,2");
    expect(screen.getByRole("tab", { name: "Cơ bản" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Cùng ngành" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Điểm tin" })).toBeNull();
  });

  it("says when a symbol has no stored price (BR-206)", async () => {
    renderSymbol("VOD.L", [
      route("GET", "/instruments/VOD.L", () => DETAIL),
      route("GET", "/instruments/VOD.L/overview", () => ({ ...VOD_OVERVIEW, sessionDate: null, returns: NO_RETURNS })),
    ]);
    expect(await screen.findByText("Chưa có dữ liệu giá")).toBeTruthy();
  });
});
