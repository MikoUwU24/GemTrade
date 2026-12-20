import { describe, expect, it } from "vitest";

import { blogCommentCreateSchema, blogModerationSchema, communitySlug, myBlogPostUpdateSchema } from "./blog-community.js";
import { BLOG_SLUG_MAX, blogSlugSchema } from "./blog.js";

const COMMENT_LIMIT = 1000;
const LONG_TITLE = 200;
const CUT_AT_SPACE = 110;

describe("community blog contracts", () => {
  it.each(["Định giá FPT", "???", "a".repeat(LONG_TITLE), `${"a".repeat(CUT_AT_SPACE)} b`])("builds a valid slug from %j", (title) => {
    const slug = communitySlug(title, "0a1b2c3d");
    expect(blogSlugSchema.safeParse(slug).success).toBe(true);
    expect(slug.length).toBeLessThanOrEqual(BLOG_SLUG_MAX);
    expect(slug.endsWith("-0a1b2c3d")).toBe(true);
  });

  it("trims comments before checking the 1..1000 length (BR-210)", () => {
    const accepts = (body: string) => blogCommentCreateSchema.safeParse({ body, parentId: null }).success;
    expect(accepts("   ")).toBe(false);
    expect(accepts("x".repeat(COMMENT_LIMIT))).toBe(true);
    expect(accepts("x".repeat(COMMENT_LIMIT + 1))).toBe(false);
  });

  it("requires a reason to remove but not to restore (BR-212)", () => {
    const target = { target: "post", id: "00000000-0000-4000-8000-000000000001" };
    expect(blogModerationSchema.safeParse({ ...target, action: "remove" }).success).toBe(false);
    expect(blogModerationSchema.safeParse({ ...target, action: "restore" }).success).toBe(true);
  });

  it("keeps official categories out of community posts (BR-207)", () => {
    expect(myBlogPostUpdateSchema.safeParse({ category: "product" }).success).toBe(false);
  });
});
