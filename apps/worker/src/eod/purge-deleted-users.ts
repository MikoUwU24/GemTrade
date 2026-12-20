import type { InternalJobResult } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

import type { MatcherDeps } from "../matcher/matcher-deps.js";
import { purgeBlogOfDeletedUsers, purgeUnusedBlogImages } from "./purge-blog.js";

const DAY_MS = 86_400_000;
const DELETED_ACCOUNT_RETENTION_DAYS = 7;

interface PurgeCounts {
  readonly usersPurged: number;
  readonly standingsDropped: number;
  readonly blogPostsDropped: number;
  readonly blogImagesDropped: number;
}

/**
 * BR-05: hard-deletes accounts soft-deleted at least 7 days ago. Sessions, tokens, watchlists,
 * paper accounts, orders and ledger entries go with them via ON DELETE CASCADE. A season counts
 * as finished once its final standings row (date >= ends_on) exists and it was not cancelled; the
 * standings job never rewrites such a season, so its rows survive with user_id and account_id set
 * to NULL and the API shows them as "Người dùng đã xóa". Rows of any other season are deleted
 * first, so a running season never keeps an anonymous entrant. Blog content follows BR-214.
 */
async function purgeDeletedUsers(db: Kysely<DB>, now: Date): Promise<PurgeCounts> {
  const cutoff = new Date(now.getTime() - DELETED_ACCOUNT_RETENTION_DAYS * DAY_MS);
  return db.transaction().execute(async (trx) => {
    await sql`SET LOCAL gemtrade.allow_ledger_delete = 'on'`.execute(trx);
    const purgedUserIds = trx.selectFrom("users").select("id").where("deleted_at", "<=", cutoff);
    const dropped = await trx
      .deleteFrom("season_standings")
      .where("user_id", "in", purgedUserIds)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("seasons")
              .select("seasons.id")
              .whereRef("seasons.id", "=", "season_standings.season_id")
              .where("seasons.cancelled_at", "is", null)
              .where(({ exists: finalRowExists, selectFrom: selectFinal }) =>
                finalRowExists(
                  selectFinal("season_standings as final")
                    .select("final.season_id")
                    .whereRef("final.season_id", "=", "seasons.id")
                    .whereRef("final.date", ">=", "seasons.ends_on"),
                ),
              ),
          ),
        ),
      )
      .executeTakeFirst();
    const blogPostsDropped = await purgeBlogOfDeletedUsers(trx, cutoff);
    const purged = await trx.deleteFrom("users").where("deleted_at", "<=", cutoff).executeTakeFirst();
    const blogImagesDropped = await purgeUnusedBlogImages(trx, cutoff);
    return {
      usersPurged: Number(purged.numDeletedRows),
      standingsDropped: Number(dropped.numDeletedRows),
      blogPostsDropped,
      blogImagesDropped,
    };
  });
}

export async function runPurgeDeletedUsers(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const counts = await purgeDeletedUsers(deps.db, deps.now());
  return {
    job: "purge-deleted-users",
    tradingDate,
    status: "success",
    rows: counts.usersPurged,
    detail: { ...counts },
  };
}
