import { z } from "zod";

import {
  BLOG_SLUG_MAX,
  blogPostCreateSchema,
  blogSlugSchema,
  type BlogCategory,
} from "./blog.js";

export const COMMUNITY_CATEGORIES = ["knowledge", "market_view"] as const satisfies readonly BlogCategory[];
export const COMMUNITY_POSTS_PER_DAY = 3;
export const COMMUNITY_IMAGES_PER_DAY = 20;
export const COMMUNITY_COMMENTS_PER_DAY = 30;
export const COMMENT_MAX_LENGTH = 1000;
export const COMMENT_EDIT_WINDOW_MINUTES = 15;
export const REPORTS_TO_AUTO_HIDE = 5;
export const MODERATION_REASON_MAX = 500;
const REPORT_NOTE_MAX = 500;
const FALLBACK_SLUG = "bai-viet";

export const BLOG_REPORT_REASONS = ["spam", "trading_advice", "abuse", "other"] as const;
export const COMMUNITY_POST_STATES = ["draft", "published", "auto_hidden", "removed"] as const;

/** Vietnamese title to a URL slug: diacritics stripped, đ/Đ to d, words joined by single hyphens. */
export function slugify(title: string): string {
  return title
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .replaceAll(/[đĐ]/g, "d")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, BLOG_SLUG_MAX)
    .replace(/-+$/, "");
}

/** BR-207: the random suffix keeps community posts from taking the slug of an official one. */
export function communitySlug(title: string, suffix: string): string {
  const base = slugify(title)
    .slice(0, BLOG_SLUG_MAX - suffix.length - 1)
    .replace(/-+$/, "");
  return `${base === "" ? FALLBACK_SLUG : base}-${suffix}`;
}

const communityCategory = z.enum(COMMUNITY_CATEGORIES);
export const myBlogPostCreateSchema = blogPostCreateSchema.omit({ slug: true }).extend({ category: communityCategory });
export const myBlogPostUpdateSchema = myBlogPostCreateSchema.partial().extend({
  action: z.enum(["save", "publish", "unpublish"]).optional(),
});
export const myBlogPostSchema = myBlogPostCreateSchema.extend({
  id: z.uuid(),
  slug: blogSlugSchema,
  state: z.enum(COMMUNITY_POST_STATES),
  moderationReason: z.string().nullable(),
  publishedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
  likeCount: z.number().int().min(0),
  commentCount: z.number().int().min(0),
});
export const myBlogListResponseSchema = z.object({
  items: z.array(myBlogPostSchema.omit({ bodyMd: true })),
  nextCursor: z.string().nullable(),
  /** Why the writer is blocked (BR-212); null while they may write. */
  blocked: z.object({ reason: z.string().nullable() }).nullable(),
});
export const myBlogPreviewBodySchema = z.strictObject({ bodyMd: blogPostCreateSchema.shape.bodyMd });

export const blogAuthorSchema = z.object({ publicId: z.uuid(), displayName: z.string(), postCount: z.number().int().min(1) });

export const blogViewerStateSchema = z.object({
  liked: z.boolean(),
  isAuthor: z.boolean(),
  likeCount: z.number().int().min(0),
});

export const blogCommentBodySchema = z.string().trim().min(1).max(COMMENT_MAX_LENGTH);
export const blogCommentCreateSchema = z.strictObject({ body: blogCommentBodySchema, parentId: z.uuid().nullable() });
export const blogCommentUpdateSchema = z.strictObject({ body: blogCommentBodySchema });
const blogCommentReplySchema = z.object({
  id: z.uuid(),
  /** null once deleted or hidden; the row stays only to hold its replies (BR-214). */
  body: z.string().nullable(),
  status: z.enum(["visible", "deleted", "hidden"]),
  authorName: z.string().nullable(),
  isPostAuthor: z.boolean(),
  createdAt: z.iso.datetime(),
  editedAt: z.iso.datetime().nullable(),
  isMine: z.boolean(),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
});
export const blogCommentSchema = blogCommentReplySchema.extend({ replies: z.array(blogCommentReplySchema) });
export const blogCommentListSchema = z.object({ items: z.array(blogCommentSchema), nextCursor: z.string().nullable() });

const moderationTarget = { target: z.enum(["post", "comment"]), id: z.uuid() };
export const blogReportCreateSchema = z.strictObject({
  ...moderationTarget,
  reason: z.enum(BLOG_REPORT_REASONS),
  note: z.string().trim().max(REPORT_NOTE_MAX).default(""),
});
export const blogModerationSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...moderationTarget, action: z.literal("remove"), reason: z.string().trim().min(1).max(MODERATION_REASON_MAX) }),
  z.strictObject({ ...moderationTarget, action: z.literal("restore") }),
]);
export const blogAuthorBlockSchema = z.strictObject({ reason: z.string().trim().min(1).max(MODERATION_REASON_MAX) });

export const blogReportedItemSchema = z.object({
  ...moderationTarget,
  postSlug: blogSlugSchema,
  postTitle: z.string(),
  /** Comment text, or the post summary. */
  excerpt: z.string(),
  moderation: z.enum(["none", "auto_hidden", "removed"]),
  moderationReason: z.string().nullable(),
  author: z.object({ publicId: z.uuid(), displayName: z.string(), blocked: z.boolean() }).nullable(),
  openReports: z.number().int().min(0),
  reports: z.array(z.object({ reason: z.enum(BLOG_REPORT_REASONS), note: z.string(), createdAt: z.iso.datetime() })),
});
export const blogReportedListSchema = z.object({
  items: z.array(blogReportedItemSchema),
  blockedAuthors: z.array(z.object({ publicId: z.uuid(), displayName: z.string(), reason: z.string().nullable() })),
});

export type CommunityCategory = (typeof COMMUNITY_CATEGORIES)[number];
export type CommunityPostState = (typeof COMMUNITY_POST_STATES)[number];
export type BlogReportReason = (typeof BLOG_REPORT_REASONS)[number];
export type MyBlogPostCreate = z.infer<typeof myBlogPostCreateSchema>;
export type MyBlogPostUpdate = z.infer<typeof myBlogPostUpdateSchema>;
export type MyBlogPost = z.infer<typeof myBlogPostSchema>;
export type MyBlogListResponse = z.infer<typeof myBlogListResponseSchema>;
export type BlogAuthor = z.infer<typeof blogAuthorSchema>;
export type BlogViewerState = z.infer<typeof blogViewerStateSchema>;
export type BlogComment = z.infer<typeof blogCommentSchema>;
export type BlogCommentReply = z.infer<typeof blogCommentReplySchema>;
export type BlogCommentList = z.infer<typeof blogCommentListSchema>;
export type BlogReportCreate = z.infer<typeof blogReportCreateSchema>;
export type BlogModeration = z.infer<typeof blogModerationSchema>;
export type BlogReportedList = z.infer<typeof blogReportedListSchema>;
export type BlogReportedItem = z.infer<typeof blogReportedItemSchema>;
