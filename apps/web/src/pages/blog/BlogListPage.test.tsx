import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route } from "../../auth/test-utils";
import { QUOTES_PATH, summary } from "./test-fixtures";

const COMMON = [
  route("GET", "/auth/me", () => problem("UNAUTHENTICATED")),
  route("GET", QUOTES_PATH, () => ({ session: "closed", quotes: [] })),
];

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BlogListPage (/blog, F-30)", () => {
  it("lists posts and switches the query with the category tabs", async () => {
    const { send } = renderApp("/blog", [
      ...COMMON,
      route("GET", "/blog/posts?limit=20", () => ({ items: [summary("1")], nextCursor: null })),
      route("GET", "/blog/posts?category=market_view&limit=20", () => ({
        items: [summary("2", { category: "market_view" })],
        nextCursor: null,
      })),
    ]);

    const first = await screen.findByRole("link", { name: /Bài mẫu 1/ });
    expect(first.getAttribute("href")).toBe("/blog/bai-mau-1");
    fireEvent.click(screen.getByRole("tab", { name: "Nhận định thị trường" }));
    expect(await screen.findByRole("link", { name: /Bài mẫu 2/ })).toBeTruthy();
    expect(send).toHaveBeenCalledWith("GET", "/blog/posts?category=market_view&limit=20");
  });

  it("pins the trading rules card on the knowledge tab", async () => {
    renderApp("/blog?category=knowledge", [
      ...COMMON,
      route("GET", "/blog/posts?category=knowledge&limit=20", () => ({ items: [], nextCursor: null })),
    ]);

    const card = await screen.findByRole("link", { name: /Giải thích luật giao dịch/ });
    expect(card.getAttribute("href")).toBe("/learn");
  });
});
