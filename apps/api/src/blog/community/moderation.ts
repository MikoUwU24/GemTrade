import {
  REPORTS_TO_AUTO_HIDE,
  type BlogModeration,
  type BlogReportCreate,
  type BlogReportedItem,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Kysely, Transaction } from "kysely";

import { ProblemError } from "../../problem.js";
import { notifyModeration, type BlogNotice, type ModerationOutcome, type NotifiedPost } from "./notify.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;

type TargetKind = BlogReportCreate["target"];
type Moderation = BlogReportedItem["moderation"];

interface Target {
  readonly kind: TargetKind;
  readonly id: string;
  readonly ownerId: string | null;
  readonly moderation: Moderation;
  readonly post: NotifiedPost;
}

const TABLE_OF = { post: "blog_posts", comment: "blog_comments" } as const;
export const REPORT_COLUMN_OF = { post: "post_id", comment: "comment_id" } as const;

function targetNotFound(kind: TargetKind, id: string): ProblemError {
  const code = kind === "post" ? "BLOG_POST_NOT_FOUND" : "BLOG_COMMENT_NOT_FOUND";
  return new ProblemError(HTTP_NOT_FOUND, code, `No community ${kind} ${id}.`);
}

async function lockPost(trx: Transaction<DB>, id: string): Promise<Target> {
  const post = await trx
    .selectFrom("blog_posts")
    .select(["id", "slug", "title", "author_id", "moderation"])
    .where("id", "=", id)
    .where("kind", "=", "community")
    // Drafts are private: to everyone but their author they do not exist.
    .where("first_published_at", "is not", null)
    .where("deleted_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (post === undefined) throw targetNotFound("post", id);
  return { kind: "post", id, ownerId: post.author_id, moderation: post.moderation as Moderation, post };
}

async function lockComment(trx: Transaction<DB>, id: string): Promise<Target> {
  const comment = await trx
    .selectFrom("blog_comments as c")
    .innerJoin("blog_posts as p", "p.id", "c.post_id")
    .select(["c.user_id", "c.moderation", "p.id as post_id", "p.slug", "p.title"])
    .where("c.id", "=", id)
    .where("c.deleted_at", "is", null)
    .forUpdate("c")
    .executeTakeFirst();
  if (comment === undefined) throw targetNotFound("comment", id);
  const post = { id: comment.post_id, slug: comment.slug, title: comment.title };
  return { kind: "comment", id, ownerId: comment.user_id, moderation: comment.moderation as Moderation, post };
}

/** Locks the row, so concurrent reports and decisions on one target run one after another. */
const LOCK_TARGET: Readonly<Record<TargetKind, (trx: Transaction<DB>, id: string) => Promise<Target>>> = {
  post: lockPost,
  comment: lockComment,
};

async function applyModeration(
  trx: Transaction<DB>,
  target: Target,
  change: { readonly outcome: ModerationOutcome; readonly reason: string | null; readonly now: Date },
): Promise<BlogNotice> {
  const { outcome, reason, now } = change;
  const moderation: Moderation = outcome === "restored" ? "none" : outcome;
  await trx.updateTable(TABLE_OF[target.kind]).set({ moderation, moderation_reason: reason }).where("id", "=", target.id).execute();
  // BR-213 covers posts; a moderated comment is simply no longer shown.
  if (target.kind === "comment" || target.ownerId === null || target.moderation === moderation) return null;
  return notifyModeration(trx, { userId: target.ownerId, post: target.post, outcome, reason, now });
}

async function countOpenReports(trx: Transaction<DB>, target: Target): Promise<number> {
  const { open } = await trx
    .selectFrom("blog_reports")
    .select((eb) => eb.fn.countAll<string>().as("open"))
    .where(REPORT_COLUMN_OF[target.kind], "=", target.id)
    .where("resolved_at", "is", null)
    .executeTakeFirstOrThrow();
  return Number(open);
}

/** BR-211: the fifth open report hides the target until an admin decides. */
export async function reportContent(
  db: Kysely<DB>,
  input: { readonly reporterId: string; readonly report: BlogReportCreate; readonly now: Date },
): Promise<BlogNotice> {
  const { reporterId, report, now } = input;
  return db.transaction().execute(async (trx) => {
    const target = await LOCK_TARGET[report.target](trx, report.id);
    if (target.ownerId === reporterId) {
      throw new ProblemError(HTTP_CONFLICT, "BLOG_OWN_CONTENT", "Delete your own content instead of reporting it.");
    }
    const column = REPORT_COLUMN_OF[report.target];
    const inserted = await trx
      .insertInto("blog_reports")
      .values({ [column]: target.id, reporter_id: reporterId, reason: report.reason, note: report.note, created_at: now })
      .onConflict((oc) => oc.columns([column, "reporter_id"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (inserted === undefined) {
      throw new ProblemError(HTTP_CONFLICT, "BLOG_ALREADY_REPORTED", `You already reported this ${report.target}.`);
    }
    if (target.moderation !== "none" || (await countOpenReports(trx, target)) < REPORTS_TO_AUTO_HIDE) return null;
    return applyModeration(trx, target, { outcome: "auto_hidden", reason: null, now });
  });
}

/** BR-212: either decision settles the open reports, so old ones never count again. */
export async function moderateContent(
  db: Kysely<DB>,
  input: { readonly decision: BlogModeration; readonly now: Date },
): Promise<BlogNotice> {
  const { decision, now } = input;
  return db.transaction().execute(async (trx) => {
    const target = await LOCK_TARGET[decision.target](trx, decision.id);
    await trx
      .updateTable("blog_reports")
      .set({ resolved_at: now })
      .where(REPORT_COLUMN_OF[target.kind], "=", target.id)
      .where("resolved_at", "is", null)
      .execute();
    return decision.action === "remove"
      ? applyModeration(trx, target, { outcome: "removed", reason: decision.reason, now })
      : applyModeration(trx, target, { outcome: "restored", reason: null, now });
  });
}

async function updateBlock(
  db: Kysely<DB>,
  publicId: string,
  block: { readonly blocked_at: Date | null; readonly blocked_reason: string | null; readonly blocked_by: string | null },
): Promise<void> {
  const updated = await db.updateTable("blog_authors").set(block).where("public_id", "=", publicId).returning("user_id").executeTakeFirst();
  if (updated === undefined) throw new ProblemError(HTTP_NOT_FOUND, "BLOG_AUTHOR_NOT_FOUND", `No author ${publicId}.`);
}

export async function blockAuthor(
  db: Kysely<DB>,
  input: { readonly publicId: string; readonly reason: string; readonly adminId: string; readonly now: Date },
): Promise<void> {
  await updateBlock(db, input.publicId, { blocked_at: input.now, blocked_reason: input.reason, blocked_by: input.adminId });
}

export async function unblockAuthor(db: Kysely<DB>, publicId: string): Promise<void> {
  await updateBlock(db, publicId, { blocked_at: null, blocked_reason: null, blocked_by: null });
}
