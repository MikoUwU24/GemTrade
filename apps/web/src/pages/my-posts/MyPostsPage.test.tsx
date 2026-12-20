import type { MyBlogPost } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messageForProblemCode } from "../../auth/error-messages";
import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";
import { reencodeImage } from "../../lib/reencode-image";
import { QUOTES_PATH } from "../blog/test-fixtures";

vi.mock("../../lib/reencode-image", () => ({ reencodeImage: vi.fn() }));

const LIST = "/me/blog/posts";
const LISTED: Omit<MyBlogPost, "bodyMd"> = {
  id: "00000000-0000-4000-8000-000000000001",
  slug: "dinh-gia-fpt-0a1b2c3d",
  title: "Định giá FPT",
  summary: "",
  category: "knowledge",
  symbols: ["FPT"],
  coverImageId: null,
  state: "draft",
  moderationReason: null,
  publishedAt: null,
  updatedAt: "2030-03-08T03:00:00.000Z",
  likeCount: 0,
  commentCount: 0,
};
const POST: MyBlogPost = { ...LISTED, bodyMd: "Nội dung" };
const ONE = `${LIST}/${POST.id}`;
// The list carries no body and its schema is strict.
const listOf = (posts: readonly Omit<MyBlogPost, "bodyMd">[], blocked: { reason: string } | null = null) =>
  route("GET", LIST, () => ({ items: posts, nextCursor: null, blocked }));
const COMMON = [
  route("GET", "/notifications/unread-count", () => ({ count: 0 })),
  route("GET", QUOTES_PATH, () => ({ session: "closed", quotes: [] })),
  route("GET", "/auth/me", () => SAMPLE_ME),
  route("POST", "/me/blog/preview", () => ({ html: "<p>xem trước</p>" })),
];

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openNewPost() {
  fireEvent.click(await screen.findByRole("button", { name: "Bài mới" }));
  fireEvent.change(screen.getByLabelText("Tiêu đề"), { target: { value: POST.title } });
  fireEvent.change(screen.getByLabelText("Mã liên quan (cách nhau bởi dấu phẩy)"), { target: { value: "fpt, " } });
}

describe("MyPostsPage (BR-207)", () => {
  it("saves a new post before publishing it, so a refused publish keeps the draft open", async () => {
    const { send } = renderApp("/my-posts", [
      ...COMMON,
      listOf([]),
      route("POST", LIST, () => POST),
      route("GET", ONE, () => POST),
      route("PATCH", ONE, () => problem("BLOG_POST_LIMIT")),
    ]);
    await openNewPost();
    fireEvent.click(screen.getByRole("button", { name: "Đăng bài" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("PATCH", ONE, { body: { action: "publish" } }));
    expect(send).toHaveBeenCalledWith("POST", LIST, {
      body: { title: POST.title, summary: "", category: "knowledge", bodyMd: "", coverImageId: null, symbols: ["FPT"] },
    });
    expect(await screen.findByText(messageForProblemCode("BLOG_POST_LIMIT") ?? "")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Tiêu đề").value).toBe(POST.title);
  });

  it("uploads the redrawn copy of an image, never the picked file", async () => {
    const clean = new File(["pixels"], "a.png", { type: "image/png" });
    vi.mocked(reencodeImage).mockResolvedValue(clean);
    const { send } = renderApp("/my-posts", [...COMMON, listOf([]), route("POST", "/me/blog/images", () => ({ id: POST.id, url: "/api/v1/blog/images/1" }))]);
    await openNewPost();
    fireEvent.change(screen.getByLabelText("Chèn ảnh vào nội dung"), { target: { files: [new File(["exif"], "a.png", { type: "image/png" })] } });
    await waitFor(() => expect(screen.getByLabelText<HTMLTextAreaElement>("Nội dung Markdown").value).toContain("![a]("));
    expect(send).toHaveBeenCalledWith("POST", "/me/blog/images", { rawBody: clean });
  });

  it("shows why a post was removed and leaves only deletion", async () => {
    const { send } = renderApp("/my-posts", [
      ...COMMON,
      listOf([{ ...LISTED, state: "removed", moderationReason: "Khuyến nghị mua" }]),
      route("DELETE", ONE, () => undefined),
    ]);
    expect(await screen.findByText("Lý do: Khuyến nghị mua")).toBeTruthy();
    expect(screen.queryByRole("button", { name: `Sửa bài ${POST.title}` })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `Xóa bài ${POST.title}` }));
    expect(send).not.toHaveBeenCalledWith("DELETE", ONE);
    fireEvent.click(screen.getByRole("button", { name: `Xác nhận xóa bài ${POST.title}` }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", ONE));
  });

  it("tells a blocked writer why and offers no new post (BR-212)", async () => {
    renderApp("/my-posts", [...COMMON, listOf([], { reason: "Spam" })]);
    expect(await screen.findByText("Bạn đang bị chặn viết bài và bình luận: Spam")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bài mới" })).toBeNull();
  });
});
