import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

const DAY_MS = 86_400_000;
const DELETED_ACCOUNT_RETENTION_DAYS = 7; // BR-05

/**
 * Hard-deletes accounts soft-deleted at least 7 days ago; sessions, tokens and watchlists
 * go with them via ON DELETE CASCADE. Returns the number of users removed. The daily
 * schedule that calls this lands in P8.
 */
export async function purgeDeletedUsers(db: Kysely<DB>, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - DELETED_ACCOUNT_RETENTION_DAYS * DAY_MS);
  const result = await db.deleteFrom("users").where("deleted_at", "<=", cutoff).executeTakeFirst();
  return Number(result.numDeletedRows);
}
