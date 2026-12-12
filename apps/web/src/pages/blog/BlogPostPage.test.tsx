import { BLOG_MARKET_VIEW_DISCLAIMER } from "@gemtrade/contracts";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route } from "../../auth/test-utils";
import { marketView, QUOTES_PATH } from "./test-fixtures";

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

describe("BlogPostPage (/blog/$slug, F-30, BR-156, BR-158)", () => {
  it("shows the disclaimer above the body, the update date, symbol chips and the sanitized HTML", async () => {
    renderApp("/blog/bai-mau-7", [...COMMON, route("GET", "/blog/posts/bai-mau-7", () => marketView())]);

    const article = await screen.findByRole("article");
    const disclaimer = within(article).getByRole("note");
    expect(disclaimer.textContent).toBe(BLOG_MARKET_VIEW_DISCLAIMER);
    expect(within(article).getByText("Cập nhật 10/03/2030")).toBeTruthy();
    expect(within(article).getByText("08/03/2030")).toBeTruthy();
    expect(within(article).getByRole("link", { name: "FPT" }).getAttribute("href")).toBe("/symbol/FPT");
    const heading = within(article).getByRole("heading", { name: "Nhận định" });
    expect(disclaimer.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(article).getByText("đậm").tagName).toBe("STRONG");
  });

  it("shows a not-found message for an unknown slug", async () => {
    renderApp("/blog/khong-co", [...COMMON, route("GET", "/blog/posts/khong-co", () => problem("BLOG_POST_NOT_FOUND"))]);
    expect(await screen.findByText("Không tìm thấy bài viết.")).toBeTruthy();
  });
});
