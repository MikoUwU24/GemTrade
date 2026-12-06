import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

export interface PushSubscriptionRecord {
  readonly id: string;
  readonly userId: string;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

export interface SavePushSubscriptionInput {
  readonly userId: string;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly now?: Date;
}

export interface DeletePushSubscriptionInput {
  readonly userId: string;
  readonly endpoint?: string;
}

/** Upserts a browser Web Push subscription keyed by endpoint. */
export async function savePushSubscription(
  db: Kysely<DB>,
  input: SavePushSubscriptionInput,
): Promise<PushSubscriptionRecord> {
  const now = input.now ?? new Date();
  const row = await db
    .insertInto("push_subscriptions")
    .values({
      user_id: input.userId,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      created_at: now,
    })
    .onConflict((oc) =>
      oc.column("endpoint").doUpdateSet({
        user_id: input.userId,
        p256dh: input.p256dh,
        auth: input.auth,
        created_at: now,
      }),
    )
    .returning(["id", "user_id", "endpoint", "p256dh", "auth"])
    .executeTakeFirstOrThrow();

  return {
    id: row.id,
    userId: row.user_id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
  };
}

/** Deletes a specific push subscription for a user, or all of their subscriptions when endpoint is omitted. */
export async function deletePushSubscription(
  db: Kysely<DB>,
  input: DeletePushSubscriptionInput,
): Promise<boolean> {
  let query = db.deleteFrom("push_subscriptions").where("user_id", "=", input.userId);
  if (input.endpoint !== undefined) {
    query = query.where("endpoint", "=", input.endpoint);
  }
  const result = await query.executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

/** Deletes a single push subscription by primary key id (used by worker on 404/410). */
export async function deletePushSubscriptionById(db: Kysely<DB>, id: string): Promise<boolean> {
  const result = await db
    .deleteFrom("push_subscriptions")
    .where("id", "=", id)
    .executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

/** Lists all stored Web Push subscriptions for a user. */
export async function listPushSubscriptions(
  db: Kysely<DB>,
  userId: string,
): Promise<readonly PushSubscriptionRecord[]> {
  const rows = await db
    .selectFrom("push_subscriptions")
    .select(["id", "user_id", "endpoint", "p256dh", "auth"])
    .where("user_id", "=", userId)
    .orderBy("created_at", "asc")
    .execute();

  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
  }));
}
