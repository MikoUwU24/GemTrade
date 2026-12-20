import { randomBytes } from "node:crypto";

import {
  BLOG_LIST_MAX,
  COMMUNITY_IMAGES_PER_DAY,
  COMMUNITY_POSTS_PER_DAY,
  communitySlug,
  type BlogImageMime,
  type CommunityCategory,
  type CommunityPostState,
  type MyBlogListResponse,
  type MyBlogPost,
  type MyBlogPostCreate,
  type MyBlogPostUpdate,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Kysely, Transaction, Updateable } from "kysely";

import { ProblemError } from "../../problem.js";
import { checkReferences } from "../admin-posts.js";
import { storeImage } from "../images.js";
import {
  encodeBlogCursor,
  findOwnPost,
  iso,
  isoOrNull,
  ownPostRows,
  parseBlogCursor,
  type BlogPostWithAuthor,
  type OwnPostKey,
} from "../queries.js";
import { blockedWriter, lockWriter, quotaDayStart } from "./writers.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_TOO_MANY = 429;
const SLUG_SUFFIX_BYTES = 4;

function postNotFound(id: string): ProblemError {
  return new ProblemError(HTTP_NOT_FOUND, "BLOG_POST_NOT_FOUND", `No post ${id} of yours; list them with GET /me/blog/posts.`);
}

function stateOf(row: BlogPostWithAuthor): CommunityPostState {
  if (row.moderation === "auto_hidden" || row.moderation === "removed") return row.moderation;
  return row.status === "draft" ? "draft" : "published";
}

function toMyPost(row: BlogPostWithAuthor): MyBlogPost {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    bodyMd: row.body_md,
    category: row.category as CommunityCategory,
    coverImageId: row.cover_image_id,
    symbols: row.symbols,
    state: stateOf(row),
    moderationReason: row.moderation_reason,
    publishedAt: row.status === "draft" ? null : isoOrNull(row.publish_at),
    updatedAt: iso(row.updated_at),
    likeCount: Number(row.like_count),
    commentCount: Number(row.comment_count),
  };
}

async function loadOwnPost(db: Kysely<DB>, post: OwnPostKey): Promise<BlogPostWithAuthor> {
  const row = await findOwnPost(db, post);
  if (row === undefined) throw postNotFound(post.id);
  return row;
}

export async function getMyPost(db: Kysely<DB>, post: OwnPostKey): Promise<MyBlogPost> {
  return toMyPost(await loadOwnPost(db, post));
}

function withoutBody(post: MyBlogPost): Omit<MyBlogPost, "bodyMd"> {
  const { bodyMd, ...rest } = post;
  void bodyMd;
  return rest;
}

export async function listMyPosts(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly cursor: string | undefined },
): Promise<MyBlogListResponse> {
  const cursor = parseBlogCursor(input.cursor);
  const rows = await ownPostRows(db, { userId: input.userId, cursor, limit: BLOG_LIST_MAX + 1 });
  const page = rows.slice(0, BLOG_LIST_MAX);
  const last = page.at(-1);
  return {
    items: page.map((row) => withoutBody(toMyPost(row))),
    nextCursor: rows.length > BLOG_LIST_MAX && last !== undefined ? encodeBlogCursor({ at: last.sort_key, id: last.id }) : null,
    blocked: await blockedWriter(db, input.userId),
  };
}

function newSlug(title: string): string {
  return communitySlug(title, randomBytes(SLUG_SUFFIX_BYTES).toString("hex"));
}

export async function createMyPost(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly body: MyBlogPostCreate; readonly now: Date },
): Promise<MyBlogPost> {
  const { userId, body, now } = input;
  await checkReferences(db, body);
  const { id } = await db.transaction().execute(async (trx) => {
    await lockWriter(trx, userId);
    return trx
      .insertInto("blog_posts")
      .values({
        kind: "community",
        slug: newSlug(body.title),
        title: body.title,
        summary: body.summary,
        body_md: body.bodyMd,
        category: body.category,
        cover_image_id: body.coverImageId,
        symbols: [...new Set(body.symbols)],
        status: "draft",
        author_id: userId,
        created_at: now,
        updated_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  });
  return getMyPost(db, { id, userId });
}

/** BR-207: first publishes today, deleted posts included, so deleting one never frees a slot. */
async function checkPostQuota(trx: Transaction<DB>, userId: string, now: Date): Promise<void> {
  const { published } = await trx
    .selectFrom("blog_posts")
    .select((eb) => eb.fn.countAll<string>().as("published"))
    .where("kind", "=", "community")
    .where("author_id", "=", userId)
    .where("first_published_at", ">=", quotaDayStart(now))
    .executeTakeFirstOrThrow();
  if (Number(published) >= COMMUNITY_POSTS_PER_DAY) {
    throw new ProblemError(HTTP_TOO_MANY, "BLOG_POST_LIMIT", `At most ${String(COMMUNITY_POSTS_PER_DAY)} new posts per day (Vietnam time); try again tomorrow.`);
  }
}

async function publishChange(
  trx: Transaction<DB>,
  input: { readonly current: BlogPostWithAuthor; readonly body: MyBlogPostUpdate; readonly userId: string; readonly now: Date },
): Promise<Updateable<DB["blog_posts"]>> {
  const { current, body, userId, now } = input;
  if (current.status !== "draft") return {};
  if ((body.bodyMd ?? current.body_md).trim() === "") {
    throw new ProblemError(HTTP_UNPROCESSABLE, "BLOG_POST_EMPTY", "Write the body before publishing.");
  }
  // Republishing keeps the first date: it neither costs a slot nor moves the post to the top.
  if (current.first_published_at !== null) return { status: "scheduled", publish_at: current.first_published_at };
  await checkPostQuota(trx, userId, now);
  return { status: "scheduled", publish_at: now, first_published_at: now };
}

/** The slug follows the title until the first publish, then shared links must keep working. */
function slugChange(current: BlogPostWithAuthor, title: string | undefined): Updateable<DB["blog_posts"]> {
  if (title === undefined || title === current.title || current.first_published_at !== null) return {};
  return { slug: newSlug(title) };
}

function contentChanges(body: MyBlogPostUpdate): Updateable<DB["blog_posts"]> {
  return {
    ...(body.title === undefined ? {} : { title: body.title }),
    ...(body.summary === undefined ? {} : { summary: body.summary }),
    ...(body.bodyMd === undefined ? {} : { body_md: body.bodyMd }),
    ...(body.category === undefined ? {} : { category: body.category }),
    ...(body.coverImageId === undefined ? {} : { cover_image_id: body.coverImageId }),
    ...(body.symbols === undefined ? {} : { symbols: [...new Set(body.symbols)] }),
  };
}

/** BR-156: readers see the update date only when what they read has changed. */
function changesPublishedContent(current: BlogPostWithAuthor, body: MyBlogPostUpdate): boolean {
  if (current.status === "draft") return false;
  return (
    (body.title !== undefined && body.title !== current.title) ||
    (body.summary !== undefined && body.summary !== current.summary) ||
    (body.bodyMd !== undefined && body.bodyMd !== current.body_md)
  );
}

function isOnlyUnpublish(body: MyBlogPostUpdate): boolean {
  return body.action === "unpublish" && Object.keys(body).length === 1;
}

export async function updateMyPost(
  db: Kysely<DB>,
  input: OwnPostKey & { readonly body: MyBlogPostUpdate; readonly now: Date },
): Promise<MyBlogPost> {
  const { id, userId, body, now } = input;
  await checkReferences(db, body);
  await db.transaction().execute(async (trx) => {
    // A blocked writer may still take a post offline; every other change is a write (BR-212).
    if (!isOnlyUnpublish(body)) await lockWriter(trx, userId);
    // Locks the row first, so a moderation that commits meanwhile is seen below.
    await trx.selectFrom("blog_posts").select("id").where("id", "=", id).forUpdate().execute();
    const current = await loadOwnPost(trx, { id, userId });
    if (current.moderation !== "none") {
      throw new ProblemError(HTTP_CONFLICT, "BLOG_POST_MODERATED", "A hidden or removed post cannot be changed; only an admin can restore it.");
    }
    const published = body.action === "publish" ? await publishChange(trx, { current, body, userId, now }) : {};
    await trx
      .updateTable("blog_posts")
      .set({
        ...contentChanges(body),
        ...slugChange(current, body.title),
        ...published,
        ...(body.action === "unpublish" ? { status: "draft" } : {}),
        ...(changesPublishedContent(current, body) ? { content_updated_at: now } : {}),
        updated_at: now,
      })
      .where("id", "=", id)
      .execute();
  });
  return getMyPost(db, { id, userId });
}

/** Soft delete: the nightly purge removes the row a week later. */
export async function deleteMyPost(db: Kysely<DB>, input: OwnPostKey & { readonly now: Date }): Promise<void> {
  const deleted = await db
    .updateTable("blog_posts")
    .set({ deleted_at: input.now })
    .where("id", "=", input.id)
    .where("kind", "=", "community")
    .where("author_id", "=", input.userId)
    .where("deleted_at", "is", null)
    .returning("id")
    .executeTakeFirst();
  if (deleted === undefined) throw postNotFound(input.id);
}

export async function storeCommunityImage(
  db: Kysely<DB>,
  image: { readonly bytes: Buffer; readonly mime: BlogImageMime; readonly uploadedBy: string; readonly createdAt: Date },
): Promise<{ readonly id: string; readonly created: boolean }> {
  return db.transaction().execute(async (trx) => {
    await lockWriter(trx, image.uploadedBy);
    const { uploaded } = await trx
      .selectFrom("blog_images")
      .select((eb) => eb.fn.countAll<string>().as("uploaded"))
      .where("uploaded_by", "=", image.uploadedBy)
      .where("created_at", ">=", quotaDayStart(image.createdAt))
      .executeTakeFirstOrThrow();
    if (Number(uploaded) >= COMMUNITY_IMAGES_PER_DAY) {
      throw new ProblemError(HTTP_TOO_MANY, "BLOG_IMAGE_LIMIT", `At most ${String(COMMUNITY_IMAGES_PER_DAY)} images per day (Vietnam time).`);
    }
    return storeImage(trx, image);
  });
}
