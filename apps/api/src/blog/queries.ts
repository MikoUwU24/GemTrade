import {
  BLOG_MARKET_VIEW_DISCLAIMER,
  type BlogCategory,
  type BlogPostAdmin,
  type BlogPostPublic,
  type BlogPostSummary,
  type BlogState,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { sql, type ExpressionBuilder, type Kysely, type Selectable } from "kysely";

import { ProblemError } from "../problem.js";
import { blogImageUrl } from "./images.js";

type BlogPostRow = Selectable<DB["blog_posts"]>;
export type BlogPostWithAuthor = BlogPostRow & { readonly author_name: string | null };

export interface BlogCursor {
  /** Postgres text of the sort timestamp (microsecond precision; a JavaScript Date would drop it). */
  readonly at: string;
  readonly id: string;
}

const SCHEDULED = "scheduled";
const PUBLISH_AT = "blog_posts.publish_at";
const PG_TIMESTAMPTZ_TEXT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function encodeBlogCursor(cursor: BlogCursor): string {
  return Buffer.from(JSON.stringify({ a: cursor.at, i: cursor.id })).toString("base64url");
}

const HTTP_BAD_REQUEST = 400;

/** Absent cursor is the first page; a cursor this API did not issue is a 400 rather than a silent restart. */
export function parseBlogCursor(raw: string | undefined): BlogCursor | null {
  if (raw === undefined) return null;
  const cursor = decodeBlogCursor(raw);
  if (cursor === null) {
    throw new ProblemError(HTTP_BAD_REQUEST, "VALIDATION_FAILED", "The cursor was not issued by this API; start again without `cursor`.");
  }
  return cursor;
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
  return new Date(row.publish_at).getTime() <= now.getTime() ? "published" : SCHEDULED;
}

/** The SQL twin of postState(...) === "published"; every public query goes through it (R5, BR-156). */
export function publishedFilter(eb: ExpressionBuilder<DB, "blog_posts">, now: Date) {
  return eb.and([eb("blog_posts.status", "=", SCHEDULED), eb(PUBLISH_AT, "<=", now)]);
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
  if (state === "published") query = query.where("blog_posts.status", "=", SCHEDULED).where(PUBLISH_AT, "<=", now);
  if (state === SCHEDULED) query = query.where("blog_posts.status", "=", SCHEDULED).where(PUBLISH_AT, ">", now);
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
export function beforeCursor(column: "blog_posts.created_at" | typeof PUBLISH_AT, cursor: BlogCursor) {
  return sql<boolean>`(${sql.ref(column)}, blog_posts.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`;
}

export interface PublicListFilter {
  readonly category: BlogCategory | undefined;
  readonly symbol: string | undefined;
  readonly cursor: BlogCursor | null;
  readonly limit: number;
  readonly now: Date;
}

export type PublishedRow = BlogPostWithAuthor & { readonly sort_key: string };

/** Published only (R5), newest publish_at first; `sort_key` is the publish_at text for the next cursor. */
export async function publishedPostRows(db: Kysely<DB>, filter: PublicListFilter): Promise<PublishedRow[]> {
  let query = postsWithAuthor(db)
    .select((eb) => eb.cast<string>(PUBLISH_AT, "text").as("sort_key"))
    .where((eb) => publishedFilter(eb, filter.now))
    .orderBy(PUBLISH_AT, "desc")
    .orderBy("blog_posts.id", "desc")
    .limit(filter.limit);
  if (filter.category !== undefined) query = query.where("blog_posts.category", "=", filter.category);
  if (filter.symbol !== undefined) query = query.where(sql<boolean>`blog_posts.symbols @> ARRAY[${filter.symbol}]::text[]`);
  if (filter.cursor !== null) query = query.where(beforeCursor(PUBLISH_AT, filter.cursor));
  return query.execute();
}

export async function findPublishedPost(db: Kysely<DB>, slug: string, now: Date): Promise<BlogPostWithAuthor | undefined> {
  return postsWithAuthor(db)
    .where("blog_posts.slug", "=", slug)
    .where((eb) => publishedFilter(eb, now))
    .executeTakeFirst();
}

export function toPostSummary(row: BlogPostWithAuthor): BlogPostSummary {
  if (row.publish_at === null) throw new Error(`Published post ${row.id} has no publish_at.`);
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    summary: row.summary,
    category: row.category as BlogCategory,
    symbols: row.symbols,
    publishedAt: iso(row.publish_at),
    cover: coverOf(row.cover_image_id),
    author: row.author_name === null ? null : { displayName: row.author_name },
    contentUpdatedAt: isoOrNull(row.content_updated_at),
  };
}

export function toPublicPost(row: BlogPostWithAuthor, html: string): BlogPostPublic {
  return { ...toPostSummary(row), html, disclaimer: disclaimerFor(row.category) };
}

export async function findImage(
  db: Kysely<DB>,
  id: string,
): Promise<{ readonly mime: string; readonly bytes: Buffer } | undefined> {
  return db.selectFrom("blog_images").select(["mime", "bytes"]).where("id", "=", id).executeTakeFirst();
}
