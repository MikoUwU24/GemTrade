import type { DB } from "@gemtrade/db";
import { insertNotification, publishNotification, type PublishNotificationInput } from "@gemtrade/notification-store";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import { sql, type Transaction } from "kysely";

export interface NotifiedPost {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
}

export type ModerationOutcome = "auto_hidden" | "removed" | "restored";

/** null when nobody has to be told. */
export type BlogNotice = PublishNotificationInput | null;

interface NotifyInput {
  readonly userId: string;
  readonly post: NotifiedPost;
  readonly now: Date;
}

function postPayload(post: NotifiedPost) {
  return { postId: post.id, postSlug: post.slug, postTitle: post.title };
}

/** BR-213: one unread notification per post, however many comments arrive before it is read. */
export async function notifyNewComment(trx: Transaction<DB>, { userId, post, now }: NotifyInput): Promise<BlogNotice> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`blog_comment_notice:${post.id}`}, 0))`.execute(trx);
  const unread = await trx
    .selectFrom("notifications")
    .select("id")
    .where("user_id", "=", userId)
    .where("type", "=", "blog_comment")
    .where("read_at", "is", null)
    .where(sql<boolean>`payload->>'postId' = ${post.id}`)
    .executeTakeFirst();
  if (unread !== undefined) return null;
  const inserted = await insertNotification(trx, { userId, type: "blog_comment", payload: postPayload(post), createdAt: now });
  return inserted === null ? null : { userId, id: inserted.id, type: "blog_comment" };
}

export async function notifyReply(trx: Transaction<DB>, { userId, post, now }: NotifyInput): Promise<BlogNotice> {
  const inserted = await insertNotification(trx, { userId, type: "blog_reply", payload: postPayload(post), createdAt: now });
  return inserted === null ? null : { userId, id: inserted.id, type: "blog_reply" };
}

export async function notifyModeration(
  trx: Transaction<DB>,
  input: NotifyInput & { readonly outcome: ModerationOutcome; readonly reason: string | null },
): Promise<BlogNotice> {
  const { userId, post, outcome, reason, now } = input;
  const payload = { ...postPayload(post), outcome, reason };
  const inserted = await insertNotification(trx, { userId, type: "blog_moderated", payload, createdAt: now });
  return inserted === null ? null : { userId, id: inserted.id, type: "blog_moderated" };
}

/** After commit. The rows are already in the inbox, so a Valkey failure only delays the live badge. */
export async function publishBlogNotices(
  deps: { readonly redis: Redis; readonly log: FastifyBaseLogger },
  notices: readonly BlogNotice[],
): Promise<void> {
  for (const notice of notices) {
    if (notice === null) continue;
    try {
      await publishNotification(deps.redis, notice);
    } catch (error) {
      deps.log.warn({ err: error, notificationId: notice.id }, "failed to publish blog notification; it stays in the inbox");
    }
  }
}
