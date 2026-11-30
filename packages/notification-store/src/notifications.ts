import {
  type Notification,
  type NotificationList,
  type NotificationType,
  notificationTypeSchema,
  userEventSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Redis } from "ioredis";
import type { Kysely, Transaction } from "kysely";

export interface InsertNotificationInput {
  readonly userId: string;
  readonly type: NotificationType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
  readonly dedupeKey?: string;
}

export interface PublishNotificationInput {
  readonly userId: string;
  readonly id: string;
  readonly type: NotificationType;
}

export interface NotificationCursor {
  readonly createdAt: Date;
  readonly id: string;
}

export interface ListNotificationsInput {
  readonly userId: string;
  readonly limit: number;
  readonly cursor?: NotificationCursor;
}

interface NotificationRow {
  readonly id: string;
  readonly type: string;
  readonly payload: unknown;
  readonly created_at: Date;
  readonly read_at: Date | null;
}

function asPayloadRecord(value: unknown, notificationId: string): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new Error(`Notification ${notificationId} has a non-object JSON payload.`);
}

function toNotification(row: NotificationRow): Notification {
  return {
    id: row.id,
    type: notificationTypeSchema.parse(row.type),
    payload: asPayloadRecord(row.payload, row.id),
    createdAt: row.created_at.toISOString(),
    readAt: row.read_at === null ? null : row.read_at.toISOString(),
  };
}

/** Inserts a notification inside an existing transaction; returns null when (user_id, dedupe_key) already exists. */
export async function insertNotification(
  trx: Transaction<DB>,
  input: InsertNotificationInput,
): Promise<{ id: string } | null> {
  const row = await trx
    .insertInto("notifications")
    .values({
      user_id: input.userId,
      type: input.type,
      payload: JSON.stringify(input.payload),
      dedupe_key: input.dedupeKey ?? null,
      created_at: input.createdAt,
    })
    .onConflict((oc) => oc.columns(["user_id", "dedupe_key"]).doNothing())
    .returning("id")
    .executeTakeFirst();

  return row === undefined ? null : { id: row.id };
}

/** Publishes a notification user event onto `user:{userId}` so subscribed WS clients receive it live. */
export async function publishNotification(
  redis: Redis,
  input: PublishNotificationInput,
): Promise<void> {
  const event = userEventSchema.parse({
    evt: "notification",
    id: input.id,
    type: input.type,
  });
  await redis.publish(`user:${input.userId}`, JSON.stringify(event));
}

/** Lists a user's notifications newest first using keyset pagination on (created_at DESC, id DESC). */
export async function listNotifications(
  db: Kysely<DB>,
  input: ListNotificationsInput,
): Promise<NotificationList> {
  let query = db
    .selectFrom("notifications")
    .select(["id", "type", "payload", "created_at", "read_at"])
    .where("user_id", "=", input.userId);

  if (input.cursor !== undefined) {
    const { createdAt, id } = input.cursor;
    query = query.where((eb) =>
      eb.or([
        eb("created_at", "<", createdAt),
        eb.and([eb("created_at", "=", createdAt), eb("id", "<", id)]),
      ]),
    );
  }

  const rows = await query
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .limit(input.limit)
    .execute();

  const items = rows.map(toNotification);
  const last = items.at(-1);
  const nextCursor =
    items.length === input.limit && last !== undefined ? `${last.createdAt}|${last.id}` : null;

  return { items, nextCursor };
}
