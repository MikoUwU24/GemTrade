import {
  BLOG_MARKET_VIEW_DISCLAIMER,
  type BlogCategory,
  type BlogPostAdmin,
  type BlogState,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { sql, type ExpressionBuilder, type Kysely, type Selectable } from "kysely";

import { blogImageUrl } from "./images.js";

type BlogPostRow = Selectable<DB["blog_posts"]>;
export type BlogPostWithAuthor = BlogPostRow & { readonly author_name: string | null };

export interface BlogCursor {
  /** Postgres text of the sort timestamp (microsecond precision; a JavaScript Date would drop it). */
  readonly at: string;
  readonly id: string;
}

const PG_TIMESTAMPTZ_TEXT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function encodeBlogCursor(cursor: BlogCursor): string {
  return Buffer.from(JSON.stringify({ a: cursor.at, i: cursor.id })).toString("base64url");
}

/** null when the cursor is not one this API issued. */
export function decodeBlogCursor(raw: string): BlogCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { a, i } = parsed as { a?: unknown; i?: unknown };
    if (typeof a !== "string" || !PG_TIMESTAMPTZ_TEXT.test(a)) return null;
    if (typeof i !== "string" || !UUID.test(i)) return null;
    return { at: a, id: i };
  } catch {
    return null;
  }
}

/** R5: a post is published at read time once its scheduled time has come; there is no publish job. */
export function postState(row: { readonly status: string; readonly publish_at: Date | string | null }, now: Date): BlogState {
  if (row.status === "draft" || row.status === "hidden") return row.status;
  if (row.publish_at === null) {
    throw new Error(`Blog post with status ${row.status} has no publish_at; the table CHECK should prevent this.`);
  }
  return new Date(row.publish_at).getTime() <= now.getTime() ? "published" : "scheduled";
}

/** The SQL twin of postState(...) === "published"; every public query goes through it (R5, BR-156). */
export function publishedFilter(eb: ExpressionBuilder<DB, "blog_posts">, now: Date) {
  return eb.and([eb("blog_posts.status", "=", "scheduled"), eb("blog_posts.publish_at", "<=", now)]);
}

export function disclaimerFor(category: string): typeof BLOG_MARKET_VIEW_DISCLAIMER | null {
  return category === "market_view" ? BLOG_MARKET_VIEW_DISCLAIMER : null;
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function isoOrNull(value: Date | string | null): string | null {
  return value === null ? null : iso(value);
}

export function toAdminPost(row: BlogPostWithAuthor, now: Date): BlogPostAdmin {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    summary: row.summary,
    bodyMd: row.body_md,
    category: row.category as BlogCategory,
    coverImageId: row.cover_image_id,
    symbols: row.symbols,
    state: postState(row, now),
    publishAt: isoOrNull(row.publish_at),
    contentUpdatedAt: isoOrNull(row.content_updated_at),
    author: row.author_name === null ? null : { displayName: row.author_name },
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function coverOf(coverImageId: string | null): { id: string; url: string } | null {
  return coverImageId === null ? null : { id: coverImageId, url: blogImageUrl(coverImageId) };
}

function postsWithAuthor(db: Kysely<DB>) {
  return db
    .selectFrom("blog_posts")
    .leftJoin("users", "users.id", "blog_posts.author_id")
    .selectAll("blog_posts")
    .select("users.nickname as author_name");
}

export interface AdminListFilter {
  readonly state: BlogState | undefined;
  readonly cursor: BlogCursor | null;
  readonly limit: number;
  readonly now: Date;
}

/** Newest created first; `sort_key` is the created_at text for the next cursor. */
export async function adminPostRows(
  db: Kysely<DB>,
  filter: AdminListFilter,
): Promise<(BlogPostWithAuthor & { readonly sort_key: string })[]> {
  const { state, cursor, now } = filter;
  let query = postsWithAuthor(db)
    .select((eb) => eb.cast<string>("blog_posts.created_at", "text").as("sort_key"))
    .orderBy("blog_posts.created_at", "desc")
    .orderBy("blog_posts.id", "desc")
    .limit(filter.limit);
  if (state === "draft" || state === "hidden") query = query.where("blog_posts.status", "=", state);
  if (state === "published") query = query.where("blog_posts.status", "=", "scheduled").where("blog_posts.publish_at", "<=", now);
  if (state === "scheduled") query = query.where("blog_posts.status", "=", "scheduled").where("blog_posts.publish_at", ">", now);
  if (cursor !== null) query = query.where(beforeCursor("blog_posts.created_at", cursor));
  return query.execute();
}

export async function findAdminPost(db: Kysely<DB>, id: string): Promise<BlogPostWithAuthor | undefined> {
  return postsWithAuthor(db).where("blog_posts.id", "=", id).executeTakeFirst();
}

export async function unknownSymbols(db: Kysely<DB>, symbols: readonly string[]): Promise<string[]> {
  if (symbols.length === 0) return [];
  const rows = await db.selectFrom("instruments").select("symbol").where("symbol", "in", [...symbols]).execute();
  const known = new Set(rows.map((row) => row.symbol));
  return symbols.filter((symbol) => !known.has(symbol));
}

export async function imageExists(db: Kysely<DB>, id: string): Promise<boolean> {
  const row = await db.selectFrom("blog_images").select("id").where("id", "=", id).executeTakeFirst();
  return row !== undefined;
}

/** Keyset condition over (timestamp column, id), newest first. */
export function beforeCursor(column: "blog_posts.created_at" | "blog_posts.publish_at", cursor: BlogCursor) {
  return sql<boolean>`(${sql.ref(column)}, blog_posts.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`;
}
