import type { BlogComment } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME, type FakeRoute } from "../../auth/test-utils";
import { marketView, QUOTES_PATH, summary } from "./test-fixtures";

const AUTHOR_ID = "00000000-0000-4000-8000-0000000000aa";
const COMMENT_ID = "00000000-0000-4000-8000-0000000000c1";
const REPLY_ID = "00000000-0000-4000-8000-0000000000c2";
const DELETE_REPLY = `/blog/comments/${REPLY_ID}`;
const POST = {
  ...marketView(),
  kind: "community" as const,
  author: { displayName: "Lan", publicId: AUTHOR_ID },
  likeCount: 3,
};
const BASE = `/blog/posts/${POST.slug}`;
const PAGE = `/blog/${POST.slug}`;
const WRITE_LABEL = "Viết bình luận";

const comment = (overrides: Partial<BlogComment> = {}): BlogComment => ({
  id: COMMENT_ID,
  body: "<b>Hay</b>",
  status: "visible",
  authorName: "Minh",
  isPostAuthor: false,
  createdAt: "2030-03-08T03:00:00.000Z",
  editedAt: null,
  isMine: false,
  canEdit: false,
  canDelete: false,
  replies: [],
  ...overrides,
});

const COMMON = [
  route("GET", "/notifications/unread-count", () => ({ count: 0 })),
  route("GET", QUOTES_PATH, () => ({ session: "closed", quotes: [] })),
];
const GUEST = [...COMMON, route("GET", "/auth/me", () => problem("UNAUTHENTICATED"))];
const MEMBER = [...COMMON, route("GET", "/auth/me", () => SAMPLE_ME)];

const postRoutes = (comments: readonly BlogComment[] = []): FakeRoute[] => [
  route("GET", BASE, () => POST),
  route("GET", `${BASE}/me`, () => ({ liked: false, isAuthor: false, likeCount: 3 })),
  route("GET", `${BASE}/comments`, () => ({ items: comments, nextCursor: null })),
];

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("community tab (BR-208)", () => {
  it("lists community posts apart from official ones, with author and counts", async () => {
    const community = summary("9", { kind: "community", author: { displayName: "Lan", publicId: AUTHOR_ID }, likeCount: 4, commentCount: 2 });
    renderApp("/blog", [
      ...GUEST,
      route("GET", "/blog/posts?limit=20", () => ({ items: [summary("1")], nextCursor: null })),
      route("GET", "/blog/posts?kind=community&limit=20", () => ({ items: [community], nextCursor: null })),
      route("GET", "/blog/posts?kind=community&sort=popular&limit=20", () => ({ items: [], nextCursor: null })),
    ]);
    await screen.findByText("Bài mẫu 1");
    fireEvent.click(screen.getByRole("tab", { name: "Cộng đồng" }));
    expect(await screen.findByText(/Lan · 4 thích · 2 bình luận/)).toBeTruthy();
    expect(screen.queryByText("Bài mẫu 1")).toBeNull();
    expect(screen.getByRole("link", { name: "Viết bài" }).getAttribute("href")).toBe("/my-posts");
    fireEvent.click(screen.getByRole("tab", { name: "Nổi bật 7 ngày" }));
    expect(await screen.findByText("Chưa có bài viết.")).toBeTruthy();
  });
});

describe("community post page (BR-208…BR-211)", () => {
  it("shows the label, warning, author link and plain share links", async () => {
    renderApp(PAGE, [...GUEST, ...postRoutes([comment()])]);
    expect((await screen.findByRole("link", { name: "Lan" })).getAttribute("href")).toBe(`/authors/${AUTHOR_ID}`);
    expect(screen.getByText(POST.disclaimer ?? "")).toBeTruthy();
    const share = screen.getByRole("link", { name: "Chia sẻ lên Facebook" });
    expect(share.getAttribute("href")).toContain(encodeURIComponent(`/blog/${POST.slug}`));
    // The body is a text node: markup in a comment never becomes an element.
    expect(await screen.findByText("<b>Hay</b>")).toBeTruthy();
  });

  it("sends a guest who wants to like to sign in and back", async () => {
    renderApp(PAGE, [...GUEST, ...postRoutes()]);
    const like = await screen.findByRole("link", { name: "Thích (3)" });
    expect(like.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(PAGE)}`);
    expect(screen.queryByLabelText(WRITE_LABEL)).toBeNull();
  });

  it("likes and takes the count from the answer", async () => {
    const { send } = renderApp(PAGE, [...MEMBER, ...postRoutes(), route("PUT", `${BASE}/like`, () => ({ liked: true, isAuthor: false, likeCount: 4 }))]);
    fireEvent.click(await screen.findByRole("button", { name: "Thích (3)" }));
    expect((await screen.findByRole("button", { name: "Đã thích (4)" })).getAttribute("aria-pressed")).toBe("true");
    expect(send.mock.calls.filter(([method]) => method === "PUT")).toHaveLength(1);
  });

});

describe("comments on a post (BR-210, BR-211)", () => {
  it("keeps the text of a refused comment and clears an accepted one", async () => {
    let isRefused = true;
    const { send } = renderApp(PAGE, [
      ...MEMBER,
      ...postRoutes(),
      route("POST", `${BASE}/comments`, () => {
        return isRefused ? problem("BLOG_COMMENT_LIMIT") : { id: COMMENT_ID };
      }),
    ]);
    const input = await screen.findByLabelText<HTMLTextAreaElement>(WRITE_LABEL);
    fireEvent.change(input, { target: { value: "Cảm ơn" } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(input.value).toBe("Cảm ơn");
    isRefused = false;
    fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
    await waitFor(() => expect(input.value).toBe(""));
    expect(send).toHaveBeenLastCalledWith("GET", `${BASE}/comments`);
    expect(send).toHaveBeenCalledWith("POST", `${BASE}/comments`, { body: { body: "Cảm ơn", parentId: null } });
  });

  it("offers only the actions the API allows and keeps a deleted thread's replies", async () => {
    const reply = comment({ id: REPLY_ID, body: "Trả lời tôi", isMine: true, canEdit: true, canDelete: true });
    const { send } = renderApp(PAGE, [
      ...MEMBER,
      ...postRoutes([comment({ body: null, status: "deleted", authorName: null, replies: [reply] })]),
      route("DELETE", DELETE_REPLY, () => undefined),
    ]);
    const list = await screen.findByRole("list", { name: "Danh sách bình luận" });
    expect(within(list).getByText("Bình luận đã xóa")).toBeTruthy();
    expect(within(list).queryByRole("button", { name: "Trả lời" })).toBeNull();
    expect(within(list).queryByRole("button", { name: "Báo cáo" })).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: "Xóa" }));
    expect(send).not.toHaveBeenCalledWith("DELETE", DELETE_REPLY);
    fireEvent.click(within(list).getByRole("button", { name: "Xóa hẳn?" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", DELETE_REPLY));
  });

});

describe("reports and official posts (BR-155, BR-211)", () => {
  it("reports a post with a reason", async () => {
    const { send } = renderApp(PAGE, [...MEMBER, ...postRoutes(), route("POST", "/blog/reports", () => undefined)]);
    fireEvent.click(await screen.findByRole("button", { name: "Báo cáo bài viết" }));
    fireEvent.change(await screen.findByLabelText("Lý do"), { target: { value: "trading_advice" } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi báo cáo" }));
    expect(await screen.findByText("Đã gửi báo cáo. Cảm ơn bạn.")).toBeTruthy();
    expect(send).toHaveBeenCalledWith("POST", "/blog/reports", { body: { target: "post", id: POST.id, reason: "trading_advice", note: "" } });
  });

  it("gives official posts no likes, comments or reports (BR-155)", async () => {
    renderApp(PAGE, [...MEMBER, route("GET", BASE, () => marketView())]);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("heading", { name: "Bình luận" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Thích/ })).toBeNull();
  });
});

describe("author page (BR-208)", () => {
  it("lists the posts of one author", async () => {
    renderApp(`/authors/${AUTHOR_ID}`, [
      ...GUEST,
      route("GET", `/blog/authors/${AUTHOR_ID}`, () => ({ publicId: AUTHOR_ID, displayName: "Lan", postCount: 1 })),
      route("GET", `/blog/posts?kind=community&author=${AUTHOR_ID}&limit=20`, () => ({ items: [summary("7", { kind: "community" })], nextCursor: null })),
    ]);
    expect(await screen.findByRole("heading", { name: "Lan" })).toBeTruthy();
    expect(await screen.findByText("Bài mẫu 7")).toBeTruthy();
  });
});
