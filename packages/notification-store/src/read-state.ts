import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

export interface MarkReadInput {
  readonly userId: string;
  readonly id: string;
  readonly now: Date;
}

export interface MarkAllReadInput {
  readonly userId: string;
  readonly now: Date;
}

/** Counts unread notifications for a user. */
export async function countUnread(db: Kysely<DB>, userId: string): Promise<number> {
  const row = await db
    .selectFrom("notifications")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("user_id", "=", userId)
    .where("read_at", "is", null)
    .executeTakeFirstOrThrow();

  return Number(row.count);
}

/** Marks a single notification read if owned by userId; preserves existing read_at. Returns false when not found/not owned. */
export async function markRead(db: Kysely<DB>, input: MarkReadInput): Promise<boolean> {
  const row = await db
    .updateTable("notifications")
    .set((eb) => ({
      read_at: eb.fn.coalesce("read_at", eb.val(input.now)),
    }))
    .where("id", "=", input.id)
    .where("user_id", "=", input.userId)
    .returning("id")
    .executeTakeFirst();

  return row !== undefined;
}

/** Marks all currently unread notifications of userId as read; returns the number of updated rows. */
export async function markAllRead(db: Kysely<DB>, input: MarkAllReadInput): Promise<number> {
  const result = await db
    .updateTable("notifications")
    .set({ read_at: input.now })
    .where("user_id", "=", input.userId)
    .where("read_at", "is", null)
    .executeTakeFirst();

  return Number(result.numUpdatedRows);
}
