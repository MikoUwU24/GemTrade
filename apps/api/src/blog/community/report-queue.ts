import type { BlogReportCreate, BlogReportedItem, BlogReportedList, BlogReportReason } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { sql, type Kysely } from "kysely";

import { iso } from "../queries.js";
import { REPORT_COLUMN_OF } from "./moderation.js";

const QUEUE_LIMIT = 100;

interface QueueRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly excerpt: string;
  readonly moderation: string;
  readonly moderation_reason: string | null;
  readonly nickname: string | null;
  readonly public_id: string | null;
  readonly blocked_at: Date | null;
  readonly open_reports: string;
}

/** Open reports of the queued row, aliased `t` in both queries below. */
function openReports(column: "post_id" | "comment_id") {
  return sql<string>`(SELECT count(*) FROM blog_reports r WHERE r.${sql.ref(column)} = t.id AND r.resolved_at IS NULL)`;
}

async function queuedPosts(db: Kysely<DB>): Promise<QueueRow[]> {
  const open = openReports("post_id");
  return db
    .selectFrom("blog_posts as t")
    .leftJoin("users as u", "u.id", "t.author_id")
    .leftJoin("blog_authors as a", "a.user_id", "t.author_id")
    .select(["t.id", "t.slug", "t.title", "t.summary as excerpt", "t.moderation", "t.moderation_reason"])
    .select(["u.nickname", "a.public_id", "a.blocked_at", open.as("open_reports")])
    .where("t.kind", "=", "community")
    .where("t.deleted_at", "is", null)
    .where(sql<boolean>`(t.moderation <> 'none' OR ${open} > 0)`)
    .orderBy(sql`${open} > 0`, "desc")
    .orderBy("t.created_at", "desc")
    .limit(QUEUE_LIMIT)
    .execute();
}

async function queuedComments(db: Kysely<DB>): Promise<QueueRow[]> {
  const open = openReports("comment_id");
  return db
    .selectFrom("blog_comments as t")
    .innerJoin("blog_posts as p", "p.id", "t.post_id")
    .leftJoin("users as u", "u.id", "t.user_id")
    .leftJoin("blog_authors as a", "a.user_id", "t.user_id")
    .select(["t.id", "p.slug", "p.title", "t.body as excerpt", "t.moderation", "t.moderation_reason"])
    .select(["u.nickname", "a.public_id", "a.blocked_at", open.as("open_reports")])
    .where("t.deleted_at", "is", null)
    .where(sql<boolean>`(t.moderation <> 'none' OR ${open} > 0)`)
    .orderBy(sql`${open} > 0`, "desc")
    .orderBy("t.created_at", "desc")
    .limit(QUEUE_LIMIT)
    .execute();
}

async function openReportRows(db: Kysely<DB>, column: "post_id" | "comment_id", targetIds: readonly string[]) {
  if (targetIds.length === 0) return [];
  return db
    .selectFrom("blog_reports")
    .select([`${column} as target_id`, "reason", "note", "created_at"])
    .where(column, "in", [...targetIds])
    .where("resolved_at", "is", null)
    .orderBy("created_at", "desc")
    .execute();
}

function queueAuthor(row: QueueRow): BlogReportedItem["author"] {
  if (row.nickname === null || row.public_id === null) return null;
  return { publicId: row.public_id, displayName: row.nickname, blocked: row.blocked_at !== null };
}

async function toQueueItems(db: Kysely<DB>, target: BlogReportCreate["target"], rows: readonly QueueRow[]): Promise<BlogReportedItem[]> {
  const reports = await openReportRows(db, REPORT_COLUMN_OF[target], rows.map((row) => row.id));
  return rows.map((row) => ({
    target,
    id: row.id,
    postSlug: row.slug,
    postTitle: row.title,
    excerpt: row.excerpt,
    moderation: row.moderation as BlogReportedItem["moderation"],
    moderationReason: row.moderation_reason,
    author: queueAuthor(row),
    openReports: Number(row.open_reports),
    reports: reports
      .filter((report) => report.target_id === row.id)
      .map((report) => ({ reason: report.reason as BlogReportReason, note: report.note, createdAt: iso(report.created_at) })),
  }));
}

/** Admin queue: the most reported content first, then what is already hidden or removed. */
export async function listReported(db: Kysely<DB>): Promise<BlogReportedList> {
  const posts = await toQueueItems(db, "post", await queuedPosts(db));
  const comments = await toQueueItems(db, "comment", await queuedComments(db));
  const blocked = await db
    .selectFrom("blog_authors as a")
    .innerJoin("users as u", "u.id", "a.user_id")
    .select(["a.public_id", "a.blocked_reason", "u.nickname"])
    .where("a.blocked_at", "is not", null)
    .orderBy("a.blocked_at", "desc")
    .execute();
  return {
    items: [...posts, ...comments].sort((left, right) => right.openReports - left.openReports),
    blockedAuthors: blocked.map((author) => ({ publicId: author.public_id, displayName: author.nickname, reason: author.blocked_reason })),
  };
}
