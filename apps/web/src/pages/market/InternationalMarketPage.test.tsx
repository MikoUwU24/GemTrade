import type { MarketOverviewResponse } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route } from "../../auth/test-utils";
import { LSE_BOARD, LSE_OVERVIEW } from "./market-page-fixtures";

const MISSING_COUNT = 2;
const BOARD = "/market/lse/board";
const FIRST_BOARD = `${BOARD}?sort=symbol&dir=asc&page=1`;
const COMMON = [
  route("GET", "/auth/me", () => problem("UNAUTHENTICATED")),
  route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
  route("GET", "/news?region=eu&limit=10", () => ({ items: [], nextCursor: null })),
  route("GET", "/news?region=jp&limit=10", () => ({ items: [], nextCursor: null })),
];

const renderLse = (overview: MarketOverviewResponse, boardPaths: readonly string[] = [FIRST_BOARD]) =>
  renderApp("/market/eu/lse", [
    ...COMMON,
    route("GET", "/market/lse/overview", () => overview),
    ...boardPaths.map((path) => route("GET", path, () => LSE_BOARD)),
  ]);

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("InternationalMarketPage (F-22, F-31)", () => {
  it("shows the last LSE session: index, breadth, movers, heatmap caption and board in GBX", async () => {
    renderLse(LSE_OVERVIEW);
    expect(await screen.findByText("Chốt phiên 18/12")).toBeTruthy();
    const index = screen.getByRole("region", { name: "Chỉ số" });
    expect(within(index).getByText("10.123,45")).toBeTruthy();
    expect(within(index).getByText("-1,25%")).toBeTruthy();
    expect(within(index).getAllByText("—")).toHaveLength(MISSING_COUNT);

    const breadth = screen.getByRole("region", { name: "Độ rộng thị trường" });
    expect(within(breadth).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["61 Tăng", "3 Đứng giá", "34 Giảm"]);
    expect(screen.getByText(/Kích thước theo giá trị giao dịch/)).toBeTruthy();

    const board = screen.getByRole("region", { name: "Bảng giá" });
    const link = await within(board).findByRole("link", { name: "VOD" });
    expect(link.getAttribute("href")).toBe("/symbol/VOD.L");
    expect(within(board).getByText("123,45 GBX")).toBeTruthy();
    expect(within(board).getByText("Chưa có dữ liệu giá")).toBeTruthy();
    expect(screen.getByText("Chưa có nguồn tin cho khu vực này")).toBeTruthy();
  });

  it("hides the price of a symbol whose data is lost and warns about a degraded market (BR-174)", async () => {
    const [gainer] = LSE_OVERVIEW.movers.gainers;
    renderLse({
      ...LSE_OVERVIEW,
      inSession: true,
      degraded: true,
      movers: { gainers: [{ ...gainer!, freshness: "lost" }], losers: [], value: [] },
    });
    const movers = await screen.findByRole("region", { name: "Cổ phiếu nổi bật" });
    expect(within(movers).queryByText("123,45 GBX")).toBeNull();
    expect(within(movers).getAllByText("—")).toHaveLength(MISSING_COUNT);
    expect(screen.getByText("Trong phiên")).toBeTruthy();
    expect(screen.getByText(/đang gián đoạn/)).toBeTruthy();
  });

});

describe("InternationalMarketPage variants and board controls (BR-200, BR-202)", () => {
  it("shows limit counts on TSE", async () => {
    renderApp("/market/jp", [
      ...COMMON,
      route("GET", "/market/tse/overview", () => ({ ...LSE_OVERVIEW, market: "tse", breadth: { ...LSE_OVERVIEW.breadth, limitUp: 4, limitDown: 0 } })),
    ]);
    const breadth = await screen.findByRole("region", { name: "Độ rộng thị trường" });
    expect(within(breadth).getByText("Trần").textContent).toBe("4 Trần");
  });

  it("sorts, filters and pages the board on the server", async () => {
    const sorted = `${BOARD}?sort=changePct&dir=desc&page=1`;
    const flipped = `${BOARD}?sort=changePct&dir=asc&page=1`;
    const second = `${BOARD}?sort=changePct&dir=asc&page=2`;
    const filtered = `${BOARD}?sort=changePct&dir=asc&sector=Banks&page=1`;
    const { send } = renderLse(LSE_OVERVIEW, [FIRST_BOARD, sorted, flipped, second, filtered]);
    const board = await screen.findByRole("region", { name: "Bảng giá" });
    await within(board).findByRole("link", { name: "VOD" });

    const percent = within(board).getByRole("button", { name: "%" });
    const expectBoardCall = (path: string) => waitFor(() => expect(send.mock.calls.some((call) => call[1] === path)).toBe(true));
    fireEvent.click(percent);
    await expectBoardCall(sorted);
    expect(within(board).getByRole("columnheader", { name: "%" }).getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(percent);
    await expectBoardCall(flipped);
    fireEvent.click(within(board).getByRole("button", { name: "Trang sau" }));
    await expectBoardCall(second);
    fireEvent.change(within(board).getByLabelText("Lọc theo ngành"), { target: { value: "Banks" } });
    await expectBoardCall(filtered);
  });

  it("says so when the overview cannot be loaded", async () => {
    renderApp("/market/us", COMMON);
    expect(await screen.findByText("Không tải được dữ liệu thị trường, vui lòng thử lại sau.")).toBeTruthy();
  });
});
