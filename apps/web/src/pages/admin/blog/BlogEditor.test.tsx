import { BLOG_IMAGE_MAX_BYTES, type BlogPostAdmin } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../../../api/context";
import { messageForProblemCode } from "../../../auth/error-messages";
import { createFakeClient, problem, route, type FakeRoute } from "../../../auth/test-utils";
import { BlogEditor } from "./BlogEditor";

const POST_ID = "00000000-0000-4000-8000-000000000001";
const DEBOUNCE_MS = 400;
const IMAGES_PATH = "/admin/blog/images";
const POST: BlogPostAdmin = {
  id: POST_ID,
  title: "Bài cũ",
  slug: "bai-cu",
  summary: "",
  category: "guide",
  symbols: [],
  bodyMd: "Nội dung",
  coverImageId: null,
  state: "draft",
  publishAt: null,
  contentUpdatedAt: null,
  author: null,
  createdAt: "2030-03-08T03:00:00.000Z",
  updatedAt: "2030-03-08T03:00:00.000Z",
};

function renderEditor(routes: readonly FakeRoute[], post: BlogPostAdmin | null = null) {
  const fake = createFakeClient(routes);
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BlogEditor post={post} onSaved={vi.fn()} />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return fake;
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("BlogEditor slug and preview (F-30)", () => {
  it("fills the slug from the title until the slug is edited by hand", () => {
    renderEditor([]);
    const slug = screen.getByLabelText<HTMLInputElement>("Đường dẫn");
    fireEvent.change(screen.getByLabelText("Tiêu đề"), { target: { value: "Đầu tư cơ bản" } });
    expect(slug.value).toBe("dau-tu-co-ban");
    fireEvent.change(slug, { target: { value: "tu-dat" } });
    fireEvent.change(screen.getByLabelText("Tiêu đề"), { target: { value: "Tiêu đề khác" } });
    expect(slug.value).toBe("tu-dat");
  });

  it("previews the Markdown through the API 400 ms after typing stops", async () => {
    const { send } = renderEditor([route("POST", "/admin/blog/preview", () => ({ html: "<p>Xem <em>trước</em></p>" }))]);
    fireEvent.change(screen.getByLabelText("Nội dung Markdown"), { target: { value: "Xem *trước*" } });
    await advance(DEBOUNCE_MS - 1);
    expect(send).not.toHaveBeenCalled();
    await advance(1);
    expect(send).toHaveBeenCalledWith("POST", "/admin/blog/preview", { body: { bodyMd: "Xem *trước*", category: "guide" } });
    await advance(0);
    expect(screen.getByText("trước").tagName).toBe("EM");
  });
});

describe("BlogEditor actions and uploads (F-30, BR-155, BR-157)", () => {
  it("schedules with publishAt converted from VN local time to ISO UTC", async () => {
    const { send } = renderEditor(
      [route("PATCH", `/admin/blog/posts/${POST_ID}`, () => ({ ...POST, state: "scheduled", publishAt: "2030-03-10T01:30:00.000Z" }))],
      POST,
    );
    fireEvent.change(screen.getByLabelText("Lịch đăng (giờ Việt Nam)"), { target: { value: "2030-03-10T08:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Lên lịch" }));
    await advance(0);
    expect(send).toHaveBeenCalledWith("PATCH", `/admin/blog/posts/${POST_ID}`, {
      body: expect.objectContaining({ action: "schedule", publishAt: "2030-03-10T01:30:00.000Z", slug: "bai-cu" }),
    });
  });

  it("refuses to schedule without a time and sends nothing (no orphan draft)", async () => {
    const { send } = renderEditor([route("POST", "/admin/blog/posts", () => POST)]);
    fireEvent.change(screen.getByLabelText("Tiêu đề"), { target: { value: "Bài mới" } });
    fireEvent.click(screen.getByRole("button", { name: "Lên lịch" }));
    await advance(0);
    expect(screen.getByRole("alert").textContent).toBe("Chọn thời điểm đăng trước khi lên lịch.");
    expect(send).not.toHaveBeenCalledWith("POST", "/admin/blog/posts", expect.anything());
  });

  it("creates a draft with the typed fields", async () => {
    const { send } = renderEditor([route("POST", "/admin/blog/posts", () => POST)]);
    fireEvent.change(screen.getByLabelText("Tiêu đề"), { target: { value: "Bài mới" } });
    fireEvent.change(screen.getByLabelText("Mã liên quan (cách nhau bởi dấu phẩy)"), { target: { value: "fpt, vnm" } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    await advance(0);
    expect(send).toHaveBeenCalledWith("POST", "/admin/blog/posts", {
      body: { title: "Bài mới", slug: "bai-moi", summary: "", category: "guide", symbols: ["FPT", "VNM"], bodyMd: "", coverImageId: null },
    });
  });

});

describe("BlogEditor uploads (F-30, BR-157)", () => {
  it("shows the size message when the server answers 413", async () => {
    renderEditor([route("POST", IMAGES_PATH, () => problem("BLOG_IMAGE_TOO_LARGE"))]);
    const file = new File(["png"], "a.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Chèn ảnh vào nội dung"), { target: { files: [file] } });
    await advance(0);
    expect(screen.getByRole("alert").textContent).toBe(messageForProblemCode("BLOG_IMAGE_TOO_LARGE"));
  });

  it("refuses a cover over 2 MiB without uploading it", async () => {
    const { send } = renderEditor([route("POST", IMAGES_PATH, () => ({ id: POST_ID, url: "/x.png" }))]);
    const file = new File([new Uint8Array(BLOG_IMAGE_MAX_BYTES + 1)], "big.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Ảnh bìa"), { target: { files: [file] } });
    await advance(0);
    expect(screen.getByRole("alert").textContent).toBe(messageForProblemCode("BLOG_IMAGE_TOO_LARGE"));
    expect(send).not.toHaveBeenCalledWith("POST", IMAGES_PATH, expect.anything());
  });

  it("inserts the uploaded image as Markdown at the end of the body", async () => {
    const id = "00000000-0000-4000-8000-0000000000aa";
    const { send } = renderEditor([route("POST", IMAGES_PATH, () => ({ id, url: `/api/v1/blog/images/${id}` }))]);
    const file = new File(["png"], "bieu-do.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Chèn ảnh vào nội dung"), { target: { files: [file] } });
    await advance(0);
    expect(send).toHaveBeenCalledWith("POST", IMAGES_PATH, { rawBody: file });
    expect(screen.getByLabelText<HTMLTextAreaElement>("Nội dung Markdown").value).toBe(`![bieu-do](/api/v1/blog/images/${id})`);
  });
});
