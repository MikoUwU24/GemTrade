import { describe, expect, it } from "vitest";
import {
  BLOG_IMAGE_MAX_BYTES, BLOG_MARKET_VIEW_DISCLAIMER, BLOG_SYMBOLS_MAX,
  blogPostCreateSchema, blogPostUpdateSchema, blogSlugSchema,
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

describe("blog contracts", () => {
  it("keeps the exact BR-157 limit and BR-158 text", () => {
    expect(BLOG_IMAGE_MAX_BYTES).toBe(TWO_MIB);
    expect(BLOG_MARKET_VIEW_DISCLAIMER).toBe("Nội dung mang tính học tập, không phải khuyến nghị đầu tư.");
  });

  it.each(["Nhan-dinh", "a--b", "-a", "a-", "a_b", "x".repeat(MAX_SLUG + 1)])("rejects slug %s", (slug) => {
    expect(blogSlugSchema.safeParse(slug).success).toBe(false);
  });

  it("accepts a Vietnamese post and caps the symbol list", () => {
    expect(blogPostCreateSchema.parse(post)).toEqual(post);
    const many = Array.from({ length: BLOG_SYMBOLS_MAX + 1 }, (_, index) => "S" + String(index));
    expect(blogPostCreateSchema.safeParse({ ...post, symbols: many }).success).toBe(false);
    expect(blogPostCreateSchema.safeParse({ ...post, symbols: many.slice(1) }).success).toBe(true);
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
