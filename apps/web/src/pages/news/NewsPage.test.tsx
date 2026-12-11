import type { NewsItem, NewsListResponse } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";

const QUOTES_PATH = "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX";
const NO_QUOTES = route("GET", QUOTES_PATH, () => ({ session: "closed", quotes: [] }));
const SIGNED_OUT = route("GET", "/auth/me", () => problem("UNAUTHENTICATED"));
const SIGNED_IN = route("GET", "/auth/me", () => SAMPLE_ME);
const VN_ONLY = route("GET", "/news/regions", () => ({ regions: ["vn"] }));
const ALL_VN = "/news?region=vn&limit=20";
const TEN_MINUTES_MS = 600_000;

function item(id: string, overrides: Partial<NewsItem> = {}): NewsItem {
  return {
    id,
    source: { id: "vietstock-chung-khoan", name: "Vietstock" },
    region: "vn",
    url: `https://news.test/${id}`,
    title: `Tin mẫu ${id}`,
    summary: `Tóm tắt ${id}`,
    language: "vi",
    publishedAt: new Date(Date.now() - TEN_MINUTES_MS).toISOString(),
    symbols: ["FPT"],
    ...overrides,
  };
}

function page(items: readonly NewsItem[], nextCursor: string | null = null): NewsListResponse {
  return { items: [...items], nextCursor };
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("NewsPage (/news, F-29)", () => {
  it("lists headlines with source, relative time, symbol chips and a new-tab link", async () => {
    renderApp("/news", [SIGNED_OUT, NO_QUOTES, VN_ONLY, route("GET", ALL_VN, () => page([item("1")]))]);

    const link = await screen.findByRole("link", { name: /Tin mẫu 1/ });
    expect(link.getAttribute("href")).toBe("https://news.test/1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    const list = screen.getByRole("list", { name: "Danh sách tin" });
    expect(within(list).getByText("Vietstock")).toBeTruthy();
    expect(within(list).getByText("10 phút trước")).toBeTruthy();
    expect(within(list).getByRole("link", { name: "FPT" }).getAttribute("href")).toBe("/symbol/FPT");
  });

  it("hides region tabs with one live region and the watchlist filter for guests", async () => {
    renderApp("/news", [SIGNED_OUT, NO_QUOTES, VN_ONLY, route("GET", ALL_VN, () => page([item("1")]))]);

    await screen.findByRole("link", { name: /Tin mẫu 1/ });
    expect(screen.queryByRole("tablist", { name: "Khu vực" })).toBeNull();
    expect(screen.queryByLabelText("Chỉ mã trong watchlist của tôi")).toBeNull();
  });

  it("shows region tabs when two regions are live and marks English items", async () => {
    renderApp("/news", [
      SIGNED_IN,
      NO_QUOTES,
      route("GET", "/news/regions", () => ({ regions: ["vn", "us"] })),
      route("GET", ALL_VN, () => page([item("1")])),
      route("GET", "/news?region=us&limit=20", () => page([item("2", { region: "us", language: "en", title: "Sample US headline" })])),
    ]);

    fireEvent.click(await screen.findByRole("tab", { name: "Mỹ" }));
    await screen.findByRole("link", { name: /Sample US headline/ });
    expect(screen.getByText("en")).toBeTruthy();
    expect(screen.getByLabelText("Chỉ mã trong watchlist của tôi")).toBeTruthy();
  });

  it("filters by symbol and loads older items", async () => {
    renderApp("/news", [
      SIGNED_OUT,
      NO_QUOTES,
      VN_ONLY,
      route("GET", ALL_VN, () => page([item("1")], "c1")),
      route("GET", "/news?region=vn&limit=20&cursor=c1", () => page([item("0")])),
      route("GET", "/news?region=vn&symbol=HPG&limit=20", () => page([])),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Xem thêm tin cũ hơn" }));
    await screen.findByRole("link", { name: /Tin mẫu 0/ });

    fireEvent.change(screen.getByPlaceholderText("Ví dụ FPT"), { target: { value: "hpg" } });
    fireEvent.click(screen.getByRole("button", { name: "Lọc" }));
    expect(await screen.findByText("Chưa có tin phù hợp.")).toBeTruthy();
  });
});
