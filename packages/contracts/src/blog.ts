import { z } from "zod";

import { SYMBOL_MAX_LENGTH } from "./markets.js";

export const BLOG_CATEGORIES = ["guide", "knowledge", "market_view", "product"] as const;
export const BLOG_KINDS = ["official", "community"] as const;
export const BLOG_STATES = ["draft", "scheduled", "published", "hidden"] as const;
export const BLOG_MARKET_VIEW_DISCLAIMER = "Nội dung mang tính học tập, không phải khuyến nghị đầu tư.";
export const BLOG_IMAGE_MAX_BYTES = 2_097_152;
export const BLOG_IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const BLOG_SYMBOLS_MAX = 10;
export const BLOG_SLUG_MAX = 120;
export const BLOG_LIST_MAX = 30;
const TITLE_MAX = 200;
const SUMMARY_MAX = 300;
const BODY_MAX = 100_000;

export type BlogImageMime = (typeof BLOG_IMAGE_MIME_TYPES)[number];
export type BlogKind = (typeof BLOG_KINDS)[number];
export type BlogCategory = (typeof BLOG_CATEGORIES)[number];
export type BlogState = (typeof BLOG_STATES)[number];

export const blogCategorySchema = z.enum(BLOG_CATEGORIES);
export const blogSlugSchema = z.string().max(BLOG_SLUG_MAX).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const postFields = {
  title: z.string().trim().min(1).max(TITLE_MAX),
  slug: blogSlugSchema,
  summary: z.string().max(SUMMARY_MAX),
  category: blogCategorySchema,
  symbols: z.array(z.string().trim().toUpperCase().min(1).max(SYMBOL_MAX_LENGTH)).max(BLOG_SYMBOLS_MAX),
};
const bodyMd = z.string().max(BODY_MAX);
export const blogPostCreateSchema = z.strictObject({
  ...postFields,
  bodyMd,
  coverImageId: z.uuid().nullable(),
});

export const blogPostUpdateSchema = blogPostCreateSchema.partial().extend({
  action: z.enum(["save", "schedule", "publish_now", "hide", "to_draft"]).optional(),
  publishAt: z.iso.datetime().optional(),
})
  .refine((post) => post.action !== "schedule" || post.publishAt !== undefined, "Scheduling requires publishAt")
  .refine((post) => post.publishAt === undefined || post.action === "schedule", "publishAt is only accepted with action schedule");

export const blogPreviewBodySchema = z.strictObject({ bodyMd, category: postFields.category });
export const blogPreviewResponseSchema = z.object({ html: z.string() });
export const blogImageResponseSchema = z.object({ id: z.uuid(), url: z.string() });

const author = z.object({ displayName: z.string() }).nullable();
const contentUpdatedAt = z.iso.datetime().nullable();
export const blogPostAdminSchema = blogPostCreateSchema.extend({
  id: z.uuid(),
  state: z.enum(BLOG_STATES),
  publishAt: z.iso.datetime().nullable(),
  contentUpdatedAt,
  author,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const blogPostSummarySchema = z.object({
  ...postFields,
  id: z.uuid(),
  publishedAt: z.iso.datetime(),
  cover: blogImageResponseSchema.nullable(),
  kind: z.enum(BLOG_KINDS),
  /** `publicId` is set on community posts only; it addresses the author page (BR-208). */
  author: z.object({ displayName: z.string(), publicId: z.uuid().optional() }).nullable(),
  contentUpdatedAt,
  likeCount: z.number().int().min(0),
  commentCount: z.number().int().min(0),
});

export const blogPostPublicSchema = blogPostSummarySchema.extend({
  html: z.string(),
  disclaimer: z.literal(BLOG_MARKET_VIEW_DISCLAIMER).nullable(),
}).refine((post) => (post.kind === "community" || post.category === "market_view") === (post.disclaimer !== null), "Invalid disclaimer");

const nextCursor = z.string().nullable();
export const blogListResponseSchema = z.object({ items: z.array(blogPostSummarySchema), nextCursor });
export const blogAdminListResponseSchema = z.object({
  items: z.array(blogPostAdminSchema.omit({ bodyMd: true })),
  nextCursor,
});

export type BlogPostCreate = z.infer<typeof blogPostCreateSchema>;
export type BlogPostUpdate = z.infer<typeof blogPostUpdateSchema>;
export type BlogPostAdmin = z.infer<typeof blogPostAdminSchema>;
export type BlogPostPublic = z.infer<typeof blogPostPublicSchema>;
export type BlogPostSummary = z.infer<typeof blogPostSummarySchema>;
export type BlogListResponse = z.infer<typeof blogListResponseSchema>;
