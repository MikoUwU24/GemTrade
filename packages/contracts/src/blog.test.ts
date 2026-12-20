import { describe, expect, it } from "vitest";
import {
  BLOG_IMAGE_MAX_BYTES, BLOG_MARKET_VIEW_DISCLAIMER, BLOG_SYMBOLS_MAX,
  blogPostCreateSchema, blogPostPublicSchema, blogPostUpdateSchema, blogSlugSchema,
} from "./blog.js";

const post = {
  title: "Nhận định thị trường tuần 1", slug: "nhan-dinh-thi-truong-tuan-1",
  summary: "Tóm tắt", bodyMd: "## Mở đầu\n\nNội dung", category: "market_view",
  coverImageId: null, symbols: ["FPT"],
};
const MAX_SLUG = 120;
const MAX_TITLE = 200;
const MAX_SUMMARY = 300;
const MAX_BODY = 100_000;
const TWO_MIB = 2_097_152;
const MAX_TAGS = 10;

describe("blog contracts", () => {
  it("keeps the exact BR-157 limit and BR-158 text", () => {
    expect(BLOG_IMAGE_MAX_BYTES).toBe(TWO_MIB);
    expect(BLOG_MARKET_VIEW_DISCLAIMER).toBe("Nội dung mang tính học tập, không phải khuyến nghị đầu tư.");
  });

  it.each(["Nhan-dinh", "a--b", "-a", "a-", "a_b", "x".repeat(MAX_SLUG + 1)])("rejects slug %s", (slug) => {
    expect(blogSlugSchema.safeParse(slug).success).toBe(false);
  });

  it("accepts a Vietnamese post and caps the symbol list", () => {
    expect(BLOG_SYMBOLS_MAX).toBe(MAX_TAGS);
    expect(blogPostCreateSchema.parse(post)).toEqual(post);
    const many = Array.from({ length: BLOG_SYMBOLS_MAX + 1 }, (_, index) => "S" + String(index));
    expect(blogPostCreateSchema.safeParse({ ...post, symbols: many }).success).toBe(false);
    expect(blogPostCreateSchema.safeParse({ ...post, symbols: many.slice(1) }).success).toBe(true);
  });

  it("requires the exact disclaimer only for market views", () => {
    const published = {
      id: "7d1f0b2e-1111-4a4a-9a9a-000000000001", title: post.title, slug: post.slug,
      summary: post.summary, symbols: post.symbols, author: null, cover: null, contentUpdatedAt: null, kind: "official", likeCount: 0, commentCount: 0,
      publishedAt: "2026-12-11T08:30:00Z", html: "<p>Bài viết</p>",
    };
    const accepts = (category: string, disclaimer: string | null) =>
      blogPostPublicSchema.safeParse({ ...published, category, disclaimer }).success;
    expect(accepts("market_view", BLOG_MARKET_VIEW_DISCLAIMER)).toBe(true);
    expect(accepts("market_view", null)).toBe(false);
    expect(accepts("guide", null)).toBe(true);
    expect(accepts("guide", BLOG_MARKET_VIEW_DISCLAIMER)).toBe(false);
  });

  it.each([
    { category: "news" }, { title: "" }, { title: "   " }, { title: "x".repeat(MAX_TITLE + 1) },
    { summary: "x".repeat(MAX_SUMMARY + 1) }, { bodyMd: "x".repeat(MAX_BODY + 1) }, { coverImageId: "bad" },
  ])("rejects invalid post %#", (invalid) => {
    expect(blogPostCreateSchema.safeParse({ ...post, ...invalid }).success).toBe(false);
  });

  it("requires an ISO instant only for scheduling", () => {
    const schedule = { action: "schedule" };
    expect(blogPostUpdateSchema.safeParse(schedule).success).toBe(false);
    expect(blogPostUpdateSchema.safeParse({ ...schedule, publishAt: "11/12/2026 15:30" }).success).toBe(false);
    expect(blogPostUpdateSchema.safeParse({ ...schedule, publishAt: "2026-12-11T08:30:00Z" }).success).toBe(true);
    expect(blogPostUpdateSchema.safeParse({ action: "publish_now" }).success).toBe(true);
  });
});
