import {
  BLOG_MARKET_VIEW_DISCLAIMER,
  type BlogCategory,
  type BlogKind,
  type BlogPostAdmin,
  type BlogPostPublic,
  type BlogPostSummary,
  type BlogState,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { sql, type ExpressionBuilder, type Kysely, type Selectable } from "kysely";

import { ProblemError } from "../problem.js";
import { blogImageUrl } from "./images.js";
import { renderCommunityHtml, renderPostHtml } from "./render.js";

type BlogPostRow = Selectable<DB["blog_posts"]>;
export type BlogPostWithAuthor = BlogPostRow & {
  readonly author_name: string | null;
  readonly author_public_id: string | null;
  readonly like_count: string;
  readonly comment_count: string;
};

export interface BlogCursor {
  /** Postgres text of the sort timestamp (microsecond precision; a JavaScript Date would drop it). */
  readonly at: string;
  readonly id: string;
}

const SCHEDULED = "scheduled";
const PUBLISH_AT = "blog_posts.publish_at";
const POST_ID = "blog_posts.id";
const STATUS = "blog_posts.status";
const KIND = "blog_posts.kind";
const CREATED_AT = "blog_posts.created_at";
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
function decodeBlogCursor(raw: string): BlogCursor | null {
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

/**
 * The SQL twin of postState(...) === "published" plus the community rules (BR-212, BR-214). Every public
 * query goes through it (R5, BR-156); the query must left-join `users` on the author.
 */
export function publishedFilter(eb: ExpressionBuilder<DB, "blog_posts" | "users">, now: Date) {
  return eb.and([
    eb(STATUS, "=", SCHEDULED),
    eb(PUBLISH_AT, "<=", now),
    eb("blog_posts.moderation", "=", "none"),
    eb("blog_posts.deleted_at", "is", null),
    // BR-214: a community post disappears as soon as its author deletes the account.
    eb.or([
      eb(KIND, "=", "official"),
      eb.and([eb("users.id", "is not", null), eb("users.deleted_at", "is", null)]),
    ]),
  ]);
}

/** BR-158, BR-208: market views and every community post. */
function disclaimerFor(post: { readonly kind: string; readonly category: string }): typeof BLOG_MARKET_VIEW_DISCLAIMER | null {
  return post.kind === "community" || post.category === "market_view" ? BLOG_MARKET_VIEW_DISCLAIMER : null;
}

export function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

export function isoOrNull(value: Date | string | null): string | null {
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

function coverOf(coverImageId: string | null): { id: string; url: string } | null {
  return coverImageId === null ? null : { id: coverImageId, url: blogImageUrl(coverImageId) };
}

/** Likes of deleted accounts stop counting at once (BR-214). */
const likeCountSql = sql<string>`(SELECT count(*) FROM blog_likes l JOIN users lu ON lu.id = l.user_id AND lu.deleted_at IS NULL WHERE l.post_id = blog_posts.id)`;
const commentCountSql = sql<string>`(SELECT count(*) FROM blog_comments c JOIN users cu ON cu.id = c.user_id AND cu.deleted_at IS NULL WHERE c.post_id = blog_posts.id AND c.deleted_at IS NULL AND c.moderation = 'none')`;

function postsWithAuthor(db: Kysely<DB>) {
  return db
    .selectFrom("blog_posts")
    .leftJoin("users", "users.id", "blog_posts.author_id")
    .leftJoin("blog_authors", "blog_authors.user_id", "blog_posts.author_id")
    .selectAll("blog_posts")
    .select(["users.nickname as author_name", "blog_authors.public_id as author_public_id"])
    .select([likeCountSql.as("like_count"), commentCountSql.as("comment_count")]);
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
    .where(KIND, "=", "official")
    .select((eb) => eb.cast<string>(CREATED_AT, "text").as("sort_key"))
    .orderBy(CREATED_AT, "desc")
    .orderBy(POST_ID, "desc")
    .limit(filter.limit);
  if (state === "draft" || state === "hidden") query = query.where(STATUS, "=", state);
  if (state === "published") query = query.where(STATUS, "=", SCHEDULED).where(PUBLISH_AT, "<=", now);
  if (state === SCHEDULED) query = query.where(STATUS, "=", SCHEDULED).where(PUBLISH_AT, ">", now);
  if (cursor !== null) query = query.where(beforeCursor(CREATED_AT, cursor));
  return query.execute();
}

/** Official posts only: admins moderate community posts but never edit them (BR-212). */
export async function findAdminPost(db: Kysely<DB>, id: string): Promise<BlogPostWithAuthor | undefined> {
  return postsWithAuthor(db).where(POST_ID, "=", id).where(KIND, "=", "official").executeTakeFirst();
}

export interface OwnPostKey {
  readonly id: string;
  readonly userId: string;
}

function ownPosts(db: Kysely<DB>, userId: string) {
  return postsWithAuthor(db)
    .where(KIND, "=", "community")
    .where("blog_posts.author_id", "=", userId)
    .where("blog_posts.deleted_at", "is", null);
}

export async function findOwnPost(db: Kysely<DB>, { id, userId }: OwnPostKey): Promise<BlogPostWithAuthor | undefined> {
  return ownPosts(db, userId).where(POST_ID, "=", id).executeTakeFirst();
}

/** A writer's community posts in any state (BR-207), newest created first. */
export async function ownPostRows(
  db: Kysely<DB>,
  filter: { readonly userId: string; readonly cursor: BlogCursor | null; readonly limit: number },
): Promise<PublishedRow[]> {
  let query = ownPosts(db, filter.userId)
    .select((eb) => eb.cast<string>(CREATED_AT, "text").as("sort_key"))
    .orderBy(CREATED_AT, "desc")
    .orderBy(POST_ID, "desc")
    .limit(filter.limit);
  if (filter.cursor !== null) query = query.where(beforeCursor(CREATED_AT, filter.cursor));
  return query.execute();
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
function beforeCursor(column: typeof CREATED_AT | typeof PUBLISH_AT, cursor: BlogCursor) {
  return sql<boolean>`(${sql.ref(column)}, blog_posts.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`;
}

export interface PublicListFilter {
  readonly category: BlogCategory | undefined;
  readonly symbol: string | undefined;
  readonly kind: BlogKind;
  /** Public id of a community author. */
  readonly authorPublicId?: string | undefined;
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
    .where(KIND, "=", filter.kind)
    .orderBy(PUBLISH_AT, "desc")
    .orderBy(POST_ID, "desc")
    .limit(filter.limit);
  if (filter.authorPublicId !== undefined) query = query.where("blog_authors.public_id", "=", filter.authorPublicId);
  if (filter.category !== undefined) query = query.where("blog_posts.category", "=", filter.category);
  if (filter.symbol !== undefined) query = query.where(sql<boolean>`blog_posts.symbols @> ARRAY[${filter.symbol}]::text[]`);
  if (filter.cursor !== null) query = query.where(beforeCursor(PUBLISH_AT, filter.cursor));
  return query.execute();
}

const POPULAR_WINDOW_MS = 604_800_000; // 7 days

/** BR-209: most liked in the last 7 days first, then newest; one page only. */
export async function popularPostRows(
  db: Kysely<DB>,
  filter: Pick<PublicListFilter, "category" | "symbol" | "limit" | "now">,
): Promise<BlogPostWithAuthor[]> {
  const since = new Date(filter.now.getTime() - POPULAR_WINDOW_MS);
  let query = postsWithAuthor(db)
    .where((eb) => publishedFilter(eb, filter.now))
    .where(KIND, "=", "community")
    .orderBy(
      sql`(SELECT count(*) FROM blog_likes rl JOIN users ru ON ru.id = rl.user_id AND ru.deleted_at IS NULL WHERE rl.post_id = blog_posts.id AND rl.created_at > ${since})`,
      "desc",
    )
    .orderBy(PUBLISH_AT, "desc")
    .orderBy(POST_ID, "desc")
    .limit(filter.limit);
  if (filter.category !== undefined) query = query.where("blog_posts.category", "=", filter.category);
  if (filter.symbol !== undefined) query = query.where(sql<boolean>`blog_posts.symbols @> ARRAY[${filter.symbol}]::text[]`);
  return query.execute();
}

export async function findPublishedPost(db: Kysely<DB>, slug: string, now: Date): Promise<BlogPostWithAuthor | undefined> {
  return postsWithAuthor(db)
    .where("blog_posts.slug", "=", slug)
    .where((eb) => publishedFilter(eb, now))
    .executeTakeFirst();
}

function publicAuthor(row: BlogPostWithAuthor): BlogPostSummary["author"] {
  if (row.author_name === null) return null;
  if (row.kind !== "community" || row.author_public_id === null) return { displayName: row.author_name };
  return { displayName: row.author_name, publicId: row.author_public_id };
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
    kind: row.kind as BlogKind,
    author: publicAuthor(row),
    contentUpdatedAt: isoOrNull(row.content_updated_at),
    likeCount: Number(row.like_count),
    commentCount: Number(row.comment_count),
  };
}

export function toPublicPost(row: BlogPostWithAuthor): BlogPostPublic {
  const html = row.kind === "community" ? renderCommunityHtml(row.body_md) : renderPostHtml(row.body_md);
  return { ...toPostSummary(row), html, disclaimer: disclaimerFor(row) };
}

export async function findImage(
  db: Kysely<DB>,
  id: string,
): Promise<{ readonly mime: string; readonly bytes: Buffer } | undefined> {
  return db.selectFrom("blog_images").select(["mime", "bytes"]).where("id", "=", id).executeTakeFirst();
}
