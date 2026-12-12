import {
  BLOG_LIST_MAX,
  type BlogPostAdmin,
  type BlogPostCreate,
  type BlogPostUpdate,
  type BlogState,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Kysely, Updateable } from "kysely";

import { ProblemError } from "../problem.js";
import {
  adminPostRows,
  encodeBlogCursor,
  parseBlogCursor,
  findAdminPost,
  imageExists,
  postState,
  toAdminPost,
  unknownSymbols,
  type BlogPostWithAuthor,
} from "./queries.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const PG_UNIQUE_VIOLATION = "23505";
const SLUG_CONSTRAINT = "blog_posts_slug_key";

type ContentField = "title" | "summary" | "bodyMd" | "category" | "coverImageId";
const CONTENT_COLUMNS: Readonly<Record<ContentField, keyof BlogPostWithAuthor>> = {
  title: "title",
  summary: "summary",
  bodyMd: "body_md",
  category: "category",
  coverImageId: "cover_image_id",
};

function postNotFound(id: string): ProblemError {
  return new ProblemError(HTTP_NOT_FOUND, "BLOG_POST_NOT_FOUND", `No blog post ${id}; list them with GET /admin/blog/posts.`);
}

function isSlugTaken(error: unknown): boolean {
  const { code, constraint } = error as { code?: unknown; constraint?: unknown };
  return code === PG_UNIQUE_VIOLATION && constraint === SLUG_CONSTRAINT;
}

async function rethrowSlugTaken<T>(slug: string | undefined, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isSlugTaken(error)) {
      throw new ProblemError(HTTP_CONFLICT, "BLOG_SLUG_TAKEN", `Slug ${slug ?? ""} is used by another post; choose another.`);
    }
    throw error;
  }
}

async function checkReferences(
  db: Kysely<DB>,
  input: { readonly symbols?: readonly string[] | undefined; readonly coverImageId?: string | null | undefined },
): Promise<void> {
  const unknown = await unknownSymbols(db, input.symbols ?? []);
  if (unknown.length > 0) {
    throw new ProblemError(HTTP_UNPROCESSABLE, "BLOG_UNKNOWN_SYMBOL", `Unknown symbols ${unknown.join(", ")}; tag listed instruments only.`);
  }
  if (input.coverImageId != null && !(await imageExists(db, input.coverImageId))) {
    throw new ProblemError(HTTP_UNPROCESSABLE, "BLOG_IMAGE_NOT_FOUND", `No image ${input.coverImageId}; upload it with POST /admin/blog/images first.`);
  }
}

function statusChange(body: BlogPostUpdate, input: { readonly now: Date; readonly isPublished: boolean }): Updateable<DB["blog_posts"]> {
  const { now, isPublished } = input;
  switch (body.action) {
    case "schedule": {
      // The schema refinement guarantees publishAt for this action.
      return { status: "scheduled", publish_at: new Date(body.publishAt ?? now) };
    }
    case "publish_now": {
      // Already live: keep its date, so pressing it again does not move the post to the top.
      return isPublished ? {} : { status: "scheduled", publish_at: now };
    }
    case "hide": {
      return { status: "hidden" };
    }
    case "to_draft": {
      return { status: "draft" };
    }
    default: {
      return {};
    }
  }
}

/** BR-156: only a content change to a post readers can already see records the update date. */
function changesPublishedContent(row: BlogPostWithAuthor, body: BlogPostUpdate, now: Date): boolean {
  if (postState(row, now) !== "published") return false;
  return (Object.keys(CONTENT_COLUMNS) as ContentField[]).some(
    (field) => body[field] !== undefined && body[field] !== row[CONTENT_COLUMNS[field]],
  );
}

function fieldChanges(body: BlogPostUpdate): Updateable<DB["blog_posts"]> {
  return {
    ...(body.title === undefined ? {} : { title: body.title }),
    ...(body.slug === undefined ? {} : { slug: body.slug }),
    ...(body.summary === undefined ? {} : { summary: body.summary }),
    ...(body.bodyMd === undefined ? {} : { body_md: body.bodyMd }),
    ...(body.category === undefined ? {} : { category: body.category }),
    ...(body.coverImageId === undefined ? {} : { cover_image_id: body.coverImageId }),
    ...(body.symbols === undefined ? {} : { symbols: [...new Set(body.symbols)] }),
  };
}

async function loadAdminPost(db: Kysely<DB>, id: string, now: Date): Promise<BlogPostAdmin> {
  const row = await findAdminPost(db, id);
  if (row === undefined) throw postNotFound(id);
  return toAdminPost(row, now);
}

export async function createPost(
  db: Kysely<DB>,
  input: { readonly body: BlogPostCreate; readonly authorId: string; readonly now: Date },
): Promise<BlogPostAdmin> {
  const { body, authorId, now } = input;
  await checkReferences(db, body);
  const { id } = await rethrowSlugTaken(body.slug, async () =>
    db
      .insertInto("blog_posts")
      .values({
        slug: body.slug,
        title: body.title,
        summary: body.summary,
        body_md: body.bodyMd,
        category: body.category,
        cover_image_id: body.coverImageId,
        symbols: [...new Set(body.symbols)],
        status: "draft",
        author_id: authorId,
        created_at: now,
        updated_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow(),
  );
  return loadAdminPost(db, id, now);
}

export async function updatePost(
  db: Kysely<DB>,
  input: { readonly id: string; readonly body: BlogPostUpdate; readonly now: Date },
): Promise<BlogPostAdmin> {
  const { id, body, now } = input;
  const current = await findAdminPost(db, id);
  if (current === undefined) throw postNotFound(id);
  await checkReferences(db, body);
  const contentUpdated = changesPublishedContent(current, body, now);
  await rethrowSlugTaken(body.slug, async () =>
    db
      .updateTable("blog_posts")
      .set({
        ...fieldChanges(body),
        ...statusChange(body, { now, isPublished: postState(current, now) === "published" }),
        ...(contentUpdated ? { content_updated_at: now } : {}),
        updated_at: now,
      })
      .where("id", "=", id)
      .execute(),
  );
  return loadAdminPost(db, id, now);
}

export async function getAdminPost(db: Kysely<DB>, id: string, now: Date): Promise<BlogPostAdmin> {
  return loadAdminPost(db, id, now);
}

export async function deleteDraft(db: Kysely<DB>, id: string, now: Date): Promise<void> {
  const current = await findAdminPost(db, id);
  if (current === undefined) throw postNotFound(id);
  if (postState(current, now) !== "draft") {
    throw new ProblemError(HTTP_CONFLICT, "BLOG_POST_NOT_DRAFT", "Only drafts can be deleted; hide a scheduled or published post instead.");
  }
  await db.deleteFrom("blog_posts").where("id", "=", id).where("status", "=", "draft").execute();
}

function withoutBody(post: BlogPostAdmin): Omit<BlogPostAdmin, "bodyMd"> {
  const { bodyMd, ...rest } = post;
  void bodyMd;
  return rest;
}

export async function listAdminPosts(
  db: Kysely<DB>,
  input: { readonly state: BlogState | undefined; readonly cursor: string | undefined; readonly now: Date },
) {
  const { state, now } = input;
  const cursor = parseBlogCursor(input.cursor);
  const rows = await adminPostRows(db, { state, cursor, limit: BLOG_LIST_MAX + 1, now });
  const page = rows.slice(0, BLOG_LIST_MAX);
  const last = page.at(-1);
  const nextCursor =
    rows.length > BLOG_LIST_MAX && last !== undefined ? encodeBlogCursor({ at: last.sort_key, id: last.id }) : null;
  return { items: page.map((row) => withoutBody(toAdminPost(row, now))), nextCursor };
}
