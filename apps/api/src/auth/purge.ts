import type { DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

const DAY_MS = 86_400_000;
const DELETED_ACCOUNT_RETENTION_DAYS = 7; // BR-05

/**
 * Hard-deletes accounts soft-deleted at least 7 days ago; sessions, tokens, watchlists,
 * paper accounts, orders, and ledger entries go with them via ON DELETE CASCADE.
 */
export async function purgeDeletedUsers(db: Kysely<DB>, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - DELETED_ACCOUNT_RETENTION_DAYS * DAY_MS);
  return db.transaction().execute(async (trx) => {
    await sql`SET LOCAL gemtrade.allow_ledger_delete = 'on'`.execute(trx);
    const result = await trx.deleteFrom("users").where("deleted_at", "<=", cutoff).executeTakeFirst();
    return Number(result.numDeletedRows);
  });
}
