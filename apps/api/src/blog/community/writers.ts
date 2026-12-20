import { MARKET_TIME_ZONE } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf, zonedMidnightMs } from "@gemtrade/trading-core";
import { sql, type Kysely, type Transaction } from "kysely";

import { ProblemError } from "../../problem.js";

const HTTP_FORBIDDEN = 403;

/**
 * Serializes one user's writes, so parallel requests cannot both take the last slot of a daily quota
 * (BR-207, BR-210), and refuses blocked writers (BR-212). Creates the public author id on first use.
 */
export async function lockWriter(trx: Transaction<DB>, userId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`blog_writer:${userId}`}, 0))`.execute(trx);
  await trx.insertInto("blog_authors").values({ user_id: userId }).onConflict((oc) => oc.column("user_id").doNothing()).execute();
  const writer = await trx.selectFrom("blog_authors").select("blocked_at").where("user_id", "=", userId).executeTakeFirstOrThrow();
  if (writer.blocked_at !== null) {
    throw new ProblemError(HTTP_FORBIDDEN, "BLOG_AUTHOR_BLOCKED", "An admin blocked this account from writing posts and comments.");
  }
}

/** Daily quotas reset at midnight, Vietnam time. */
export function quotaDayStart(now: Date): Date {
  return new Date(zonedMidnightMs(tradingDateOf(now), MARKET_TIME_ZONE.vn));
}

export async function blockedWriter(db: Kysely<DB>, userId: string): Promise<{ readonly reason: string | null } | null> {
  const writer = await db
    .selectFrom("blog_authors")
    .select("blocked_reason")
    .where("user_id", "=", userId)
    .where("blocked_at", "is not", null)
    .executeTakeFirst();
  return writer === undefined ? null : { reason: writer.blocked_reason };
}
