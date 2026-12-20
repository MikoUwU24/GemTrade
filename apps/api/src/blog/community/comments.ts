import {
  COMMENT_EDIT_WINDOW_MINUTES,
  COMMUNITY_COMMENTS_PER_DAY,
  type BlogCommentList,
  type BlogCommentReply,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { sql, type Kysely, type Transaction } from "kysely";

import { ProblemError } from "../../problem.js";
import { encodeBlogCursor, iso, isoOrNull, parseBlogCursor, type BlogPostWithAuthor } from "../queries.js";
import { notifyNewComment, notifyReply, type BlogNotice } from "./notify.js";
import { requireCommunityPost } from "./reactions.js";
import { lockWriter, quotaDayStart } from "./writers.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY = 429;
const THREADS_PER_PAGE = 20;
const MINUTE_MS = 60_000;

interface CommentViewer {
  readonly userId: string | null;
  readonly now: Date;
}

/** Visible to readers: not deleted, not moderated, and the writer's account still exists (BR-211, BR-214). */
const VISIBLE = sql<boolean>`(c.deleted_at IS NULL AND c.moderation = 'none' AND u.id IS NOT NULL AND u.deleted_at IS NULL)`;
const HAS_VISIBLE_REPLY = sql<boolean>`EXISTS (
  SELECT 1 FROM blog_comments r JOIN users ru ON ru.id = r.user_id AND ru.deleted_at IS NULL
  WHERE r.parent_id = c.id AND r.deleted_at IS NULL AND r.moderation = 'none')`;

function commentNotFound(id: string): ProblemError {
  return new ProblemError(HTTP_NOT_FOUND, "BLOG_COMMENT_NOT_FOUND", `No comment ${id} available for this.`);
}

function commentRows(db: Kysely<DB>) {
  return db
    .selectFrom("blog_comments as c")
    .leftJoin("users as u", "u.id", "c.user_id")
    .select(["c.id", "c.parent_id", "c.user_id", "c.body", "c.moderation", "c.created_at", "c.edited_at", "u.nickname"])
    .select(VISIBLE.as("visible"));
}

type CommentRow = Awaited<ReturnType<ReturnType<typeof commentRows>["execute"]>>[number];

function canStillEdit(createdAt: Date | string, now: Date): boolean {
  return now.getTime() - new Date(createdAt).getTime() <= COMMENT_EDIT_WINDOW_MINUTES * MINUTE_MS;
}

function toPlaceholder(row: CommentRow): BlogCommentReply {
  return {
    id: row.id,
    body: null,
    status: row.moderation === "none" ? "deleted" : "hidden",
    authorName: null,
    isPostAuthor: false,
    createdAt: iso(row.created_at),
    editedAt: null,
    isMine: false,
    canEdit: false,
    canDelete: false,
  };
}

function toComment(row: CommentRow, input: CommentViewer & { readonly postAuthorId: string | null }): BlogCommentReply {
  const { userId, now, postAuthorId } = input;
  if (!row.visible) return toPlaceholder(row);
  const isMine = userId !== null && row.user_id === userId;
  return {
    id: row.id,
    body: row.body,
    status: "visible",
    authorName: row.nickname,
    isPostAuthor: row.user_id === postAuthorId,
    createdAt: iso(row.created_at),
    editedAt: isoOrNull(row.edited_at),
    isMine,
    canEdit: isMine && canStillEdit(row.created_at, now),
    canDelete: isMine || (userId !== null && userId === postAuthorId),
  };
}

async function visibleReplies(db: Kysely<DB>, parentIds: readonly string[]): Promise<CommentRow[]> {
  if (parentIds.length === 0) return [];
  return commentRows(db).where("c.parent_id", "in", [...parentIds]).where(VISIBLE).orderBy("c.created_at").orderBy("c.id").execute();
}

/** Oldest thread first. A deleted or hidden comment is listed only while it still holds visible replies. */
export async function listComments(
  db: Kysely<DB>,
  input: CommentViewer & { readonly slug: string; readonly cursor: string | undefined },
): Promise<BlogCommentList> {
  const cursor = parseBlogCursor(input.cursor);
  const post = await requireCommunityPost(db, input.slug, input.now);
  let query = commentRows(db)
    .select((eb) => eb.cast<string>("c.created_at", "text").as("sort_key"))
    .where("c.post_id", "=", post.id)
    .where("c.parent_id", "is", null)
    .where((eb) => eb.or([VISIBLE, HAS_VISIBLE_REPLY]))
    .orderBy("c.created_at")
    .orderBy("c.id")
    .limit(THREADS_PER_PAGE + 1);
  if (cursor !== null) query = query.where(sql<boolean>`(c.created_at, c.id) > (${cursor.at}::timestamptz, ${cursor.id}::uuid)`);
  const rows = await query.execute();
  const page = rows.slice(0, THREADS_PER_PAGE);
  const last = page.at(-1);
  const replies = await visibleReplies(db, page.map((row) => row.id));
  const viewer = { userId: input.userId, now: input.now, postAuthorId: post.author_id };
  return {
    items: page.map((row) => ({
      ...toComment(row, viewer),
      replies: replies.filter((reply) => reply.parent_id === row.id).map((reply) => toComment(reply, viewer)),
    })),
    nextCursor: rows.length > THREADS_PER_PAGE && last !== undefined ? encodeBlogCursor({ at: last.sort_key, id: last.id }) : null,
  };
}

/** BR-210: deleted comments still count, so deleting one never frees a slot. */
async function checkCommentQuota(trx: Transaction<DB>, userId: string, now: Date): Promise<void> {
  const { written } = await trx
    .selectFrom("blog_comments")
    .select((eb) => eb.fn.countAll<string>().as("written"))
    .where("user_id", "=", userId)
    .where("created_at", ">=", quotaDayStart(now))
    .executeTakeFirstOrThrow();
  if (Number(written) >= COMMUNITY_COMMENTS_PER_DAY) {
    throw new ProblemError(HTTP_TOO_MANY, "BLOG_COMMENT_LIMIT", `At most ${String(COMMUNITY_COMMENTS_PER_DAY)} comments per day (Vietnam time).`);
  }
}

/** Only a visible top-level comment of the same post takes replies (one level, BR-210). */
async function parentWriter(trx: Transaction<DB>, parentId: string, postId: string): Promise<string | null> {
  const parent = await commentRows(trx)
    .where("c.id", "=", parentId)
    .where("c.post_id", "=", postId)
    .where("c.parent_id", "is", null)
    .where(VISIBLE)
    .executeTakeFirst();
  if (parent === undefined) throw commentNotFound(parentId);
  return parent.user_id;
}

/** BR-213: the parent's writer gets the reply notice, the post author the comment notice; never both, never the writer. */
async function notifyComment(
  trx: Transaction<DB>,
  input: { readonly post: BlogPostWithAuthor; readonly writerId: string; readonly parentWriterId: string | null; readonly now: Date },
): Promise<BlogNotice[]> {
  const { post, writerId, parentWriterId, now } = input;
  const notices: BlogNotice[] = [];
  if (parentWriterId !== null && parentWriterId !== writerId) {
    notices.push(await notifyReply(trx, { userId: parentWriterId, post, now }));
  }
  if (post.author_id !== null && post.author_id !== writerId && post.author_id !== parentWriterId) {
    notices.push(await notifyNewComment(trx, { userId: post.author_id, post, now }));
  }
  return notices;
}

export async function createComment(
  db: Kysely<DB>,
  input: { readonly slug: string; readonly userId: string; readonly body: string; readonly parentId: string | null; readonly now: Date },
): Promise<{ readonly id: string; readonly notices: readonly BlogNotice[] }> {
  const { slug, userId, body, parentId, now } = input;
  return db.transaction().execute(async (trx) => {
    await lockWriter(trx, userId);
    const post = await requireCommunityPost(trx, slug, now);
    const parentWriterId = parentId === null ? null : await parentWriter(trx, parentId, post.id);
    await checkCommentQuota(trx, userId, now);
    const { id } = await trx
      .insertInto("blog_comments")
      .values({ post_id: post.id, parent_id: parentId, user_id: userId, body, created_at: now })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { id, notices: await notifyComment(trx, { post, writerId: userId, parentWriterId, now }) };
  });
}

export async function editComment(
  db: Kysely<DB>,
  input: { readonly id: string; readonly userId: string; readonly body: string; readonly now: Date },
): Promise<void> {
  const { id, userId, body, now } = input;
  await db.transaction().execute(async (trx) => {
    await lockWriter(trx, userId);
    const comment = await commentRows(trx).where("c.id", "=", id).where("c.user_id", "=", userId).where(VISIBLE).executeTakeFirst();
    if (comment === undefined) throw commentNotFound(id);
    if (!canStillEdit(comment.created_at, now)) {
      throw new ProblemError(HTTP_CONFLICT, "BLOG_COMMENT_EDIT_EXPIRED", `Comments can be edited for ${String(COMMENT_EDIT_WINDOW_MINUTES)} minutes; delete it instead.`);
    }
    if (body === comment.body) return;
    await trx.updateTable("blog_comments").set({ body, edited_at: now }).where("id", "=", id).execute();
  });
}

/** By its writer, or by the author of the post it stands under (BR-210). */
export async function deleteComment(db: Kysely<DB>, input: { readonly id: string; readonly userId: string; readonly now: Date }): Promise<void> {
  const ownPostIds = db.selectFrom("blog_posts").select("id").where("author_id", "=", input.userId).where("kind", "=", "community");
  const deleted = await db
    .updateTable("blog_comments")
    .set({ deleted_at: input.now })
    .where("id", "=", input.id)
    .where("deleted_at", "is", null)
    .where((eb) => eb.or([eb("user_id", "=", input.userId), eb("post_id", "in", ownPostIds)]))
    .returning("id")
    .executeTakeFirst();
  if (deleted === undefined) throw commentNotFound(input.id);
}
