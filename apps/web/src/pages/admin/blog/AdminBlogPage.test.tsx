import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp, route, SAMPLE_ME } from "../../../auth/test-utils";

const ADMIN = { ...SAMPLE_ME, role: "admin" as const };
const INDEX_QUOTES = "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX";
const DRAFT_ID = "00000000-0000-4000-8000-000000000009";
const COMMON = [
  route("GET", "/notifications/unread-count", () => ({ count: 0 })),
  route("GET", INDEX_QUOTES, () => ({ session: "closed", quotes: [] })),
];
const DRAFT = {
  id: DRAFT_ID,
  title: "Nháp thử",
  slug: "nhap-thu",
  summary: "",
  category: "guide",
  symbols: [],
  coverImageId: null,
  state: "draft",
  publishAt: null,
  contentUpdatedAt: null,
  author: null,
  createdAt: "2030-03-08T03:00:00.000Z",
  updatedAt: "2030-03-08T03:00:00.000Z",
};

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AdminBlogPage (/admin/blog, F-30)", () => {
  it("lists posts with state badges, filters by state and deletes a draft", async () => {
    const { send } = renderApp("/admin/blog", [
      ...COMMON,
      route("GET", "/auth/me", () => ADMIN),
      route("GET", "/admin/blog/posts", () => ({ items: [DRAFT], nextCursor: null })),
      route("GET", "/admin/blog/posts?state=draft", () => ({ items: [DRAFT], nextCursor: null })),
      route("DELETE", `/admin/blog/posts/${DRAFT_ID}`, () => null),
    ]);

    expect(await screen.findByText("Nháp", { selector: "span" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Lọc trạng thái"), { target: { value: "draft" } });
    await waitFor(() => expect(send).toHaveBeenCalledWith("GET", "/admin/blog/posts?state=draft"));
    fireEvent.click(await screen.findByRole("button", { name: "Xóa nháp Nháp thử" }));
    // One click only asks; a stray click must not delete the draft.
    expect(send).not.toHaveBeenCalledWith("DELETE", `/admin/blog/posts/${DRAFT_ID}`);
    fireEvent.click(screen.getByRole("button", { name: "Hủy xóa nháp Nháp thử" }));
    fireEvent.click(screen.getByRole("button", { name: "Xóa nháp Nháp thử" }));
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận xóa nháp Nháp thử" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", `/admin/blog/posts/${DRAFT_ID}`));
  });

  it("refuses non-admins", async () => {
    renderApp("/admin/blog", [...COMMON, route("GET", "/auth/me", () => SAMPLE_ME)]);
    expect(await screen.findByText("Không có quyền")).toBeTruthy();
  });
});
