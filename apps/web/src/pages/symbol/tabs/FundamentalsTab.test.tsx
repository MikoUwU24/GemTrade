import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { problem, route } from "../../../auth/test-utils";
import { FundamentalsTab } from "./FundamentalsTab";
import { renderWithApi } from "./test-render";
import { netMargin } from "./TrendChart";

const BASE = "/fundamentals/FPT";
const REVENUE = 1_234_500_000_000;
const FY = { latest: 2025, prior: 2024 } as const;
const PE = { self: 10, peer: 12 } as const;
const PROFIT = 123_450_000_000;
const year = (fiscalYear: number) => ({ fiscalYear, fiscalQuarter: 0, publicDate: `${String(fiscalYear + 1)}-01-20` });
const YEARS = {
  symbol: "FPT", source: "Vietcap", companyType: "normal", period: "year",
  periods: [year(FY.latest), year(FY.prior)],
  rows: [
    { itemCode: "isa3", label: "Doanh thu thuần", values: [REVENUE, 0] },
    { itemCode: "isa22", label: "Lợi nhuận sau thuế của cổ đông công ty mẹ", values: [PROFIT, null] },
  ],
};
const QUARTERS = { ...YEARS, period: "quarter", periods: [{ fiscalYear: 2025, fiscalQuarter: 4, publicDate: null }], rows: [{ itemCode: "isa3", label: "Doanh thu thuần", values: [REVENUE] }] };
const metrics = (pe: number | null) => ({ pe, pb: null, roe: null, revenueGrowthYoy: null, profitGrowthYoy: null });
const PEERS = {
  symbol: "FPT", source: "Vietcap", industry: "Công nghệ", asOf: "2026-03-06", period: "Q4/2025",
  peers: [{ ...metrics(PE.self), symbol: "FPT", self: true, period: "Q4/2025" }, { ...metrics(PE.peer), symbol: "CMG", self: false, period: "Q4/2025" }],
  median: metrics(null), medianReason: "fewer_than_5", reason: null,
};
const holder = (index: number) => ({ ownerName: `Cổ đông ${String(index)}`, ownerCode: null, position: null, quantity: 1000, percentage: 0.05, ownerType: null, publicDate: "2026-02-01" });
const SHAREHOLDERS = { symbol: "FPT", source: "Vietcap", items: Array.from({ length: 12 }, (_, index) => holder(index + 1)) };
const DIVIDENDS = { symbol: "FPT", items: [{ kind: "cash_dividend", exDate: "2029-06-10", recordDate: null, paymentDate: null, cashPerShare: 2000, ratioNumerator: null, ratioDenominator: null, source: "dnse" }] };

function routes(statements = YEARS) {
  return [
    route("GET", `${BASE}/statements?period=year`, () => statements),
    route("GET", `${BASE}/statements?period=quarter`, () => QUARTERS),
    route("GET", `${BASE}/peers`, () => PEERS),
    route("GET", `${BASE}/shareholders`, () => SHAREHOLDERS),
    route("GET", `${BASE}/dividends`, () => DIVIDENDS),
  ];
}

afterEach(cleanup);

describe("FundamentalsTab statements (F-25, BR-131)", () => {
  it("shows figures in tỷ đồng with one decimal, oldest period first, and refetches for Quý", async () => {
    const { send } = renderWithApi(<FundamentalsTab symbol="FPT" />, routes());
    const table = await screen.findByRole("table", { name: "Báo cáo tài chính (tỷ đồng)" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Chỉ tiêu (tỷ đồng)", "2024", "2025"]);
    expect(within(table).getByRole("row", { name: /Doanh thu thuần/ }).textContent).toContain("1.234,5");
    expect(screen.getByText("Kỳ: 2024–2025 (công bố 20/01/2026)")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Quý" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("GET", `${BASE}/statements?period=quarter`));
    expect(await screen.findByRole("columnheader", { name: "Q4/2025" })).toBeTruthy();
  });

  it("computes net margin as net profit / revenue and leaves it out when revenue is 0", () => {
    expect(netMargin({ revenue: REVENUE, netProfit: PROFIT })).toBeCloseTo(PROFIT / REVENUE);
    expect(netMargin({ revenue: 0, netProfit: PROFIT })).toBeUndefined();
    expect(netMargin({ revenue: REVENUE, netProfit: null })).toBeUndefined();
  });

  it("says when the symbol has no fundamentals", async () => {
    renderWithApi(<FundamentalsTab symbol="FPT" />, [route("GET", `${BASE}/statements?period=year`, () => problem("FUNDAMENTALS_NOT_FOUND"))]);
    expect(await screen.findByText("Chưa có dữ liệu cơ bản cho mã này.")).toBeTruthy();
  });
});

describe("FundamentalsTab peers, shareholders, dividends (F-25, BR-131)", () => {
  it("highlights the symbol, shows a dash median with the reason, and labels every block", async () => {
    renderWithApi(<FundamentalsTab symbol="FPT" />, routes());
    const peers = await screen.findByRole("region", { name: "So sánh cùng ngành (Công nghệ)" });
    expect(within(peers).getByRole("row", { name: /FPT/ }).getAttribute("aria-current")).toBe("true");
    const median = within(peers).getByRole("row", { name: /Trung vị ngành/ });
    const peCell = median.querySelectorAll("td")[0];
    expect(peCell?.textContent).toBe("—");
    expect(peCell?.getAttribute("title")).toBe("Cần ≥ 5 mã có dữ liệu");
    expect(within(peers).getByText("Kỳ: Q4/2025, dữ liệu ngày 06/03/2026")).toBeTruthy();
    for (const name of ["Báo cáo tài chính", "So sánh cùng ngành (Công nghệ)", "Cổ đông lớn", "Lịch sử cổ tức"]) {
      const block = screen.getByRole("region", { name });
      expect(within(block).getByText(/^Kỳ: /)).toBeTruthy();
      expect(within(block).getByText(/^Nguồn: /)).toBeTruthy();
    }
  });

  it("shows the top 10 shareholders, then all on demand, and dividend details", async () => {
    renderWithApi(<FundamentalsTab symbol="FPT" />, routes());
    const holders = await screen.findByRole("region", { name: "Cổ đông lớn" });
    await within(holders).findByText("Cổ đông 1");
    expect(within(holders).queryByText("Cổ đông 11")).toBeNull();
    fireEvent.click(within(holders).getByRole("button", { name: "Xem tất cả (12)" }));
    expect(within(holders).getByText("Cổ đông 12")).toBeTruthy();
    const dividends = screen.getByRole("region", { name: "Lịch sử cổ tức" });
    expect(await within(dividends).findByText("Tiền mặt 2.000 đ/cp")).toBeTruthy();
    expect(within(dividends).getByText("Nguồn: dnse")).toBeTruthy();
  });
});
