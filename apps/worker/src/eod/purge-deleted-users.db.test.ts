import { closeDb, createDb } from "@gemtrade/db";
import {
  createCompetitionAccount,
  createVerifiedTestUser,
  deleteTestUsers,
  ensureBaseAccount,
  loadRuleSet,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { silentLog, TEST_DATABASE_URL, TEST_VALKEY_URL } from "../matcher/test-support.js";
import { createEodJobs } from "./jobs.js";

const DOMAIN = "wk-eod-purge.example";
const SEASON_PREFIX = "WkPurgeSeason-";
const NOW = new Date("2030-10-20T17:00:00.000Z");
const TRADING_DATE = "2030-10-20";
const DAY_MS = 86_400_000;
const SECOND_MS = 1_000;
const RETENTION_DAYS = 7;
const STILL_RETAINED_DAYS = 6;
const INITIAL_CASH = 100_000_000;
const PURGED_AT = new Date(NOW.getTime() - RETENTION_DAYS * DAY_MS - SECOND_MS);

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);

function purge() {
  return createEodJobs({
    db,
    redis,
    rules: (tradingDate) => loadRuleSet(db, tradingDate),
    now: () => NOW,
    log: silentLog,
    channels: { tradeOrders: "test:eod-purge:orders" },
  })["purge-deleted-users"](TRADING_DATE);
}

async function createUser(name: string, deletedAt: Date | null): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  await db.updateTable("users").set({ deleted_at: deletedAt }).where("id", "=", userId).execute();
  return userId;
}

async function userExists(userId: string): Promise<boolean> {
  const row = await db.selectFrom("users").select("id").where("id", "=", userId).executeTakeFirst();
  return row !== undefined;
}

async function insertSeason(input: { readonly name: string; readonly startsOn: string; readonly endsOn: string }): Promise<string> {
  const row = await db
    .insertInto("seasons")
    .values({
      name: `${SEASON_PREFIX}${input.name}`,
      market: "vn",
      starts_on: input.startsOn,
      ends_on: input.endsOn,
      account_kind: "base",
      initial_cash: INITIAL_CASH,
      rules: JSON.stringify({}),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function enterWithStanding(input: { readonly seasonId: string; readonly userId: string; readonly date: string }): Promise<void> {
  const account = await db.transaction().execute((trx) =>
    createCompetitionAccount(trx, {
      userId: input.userId,
      seasonId: input.seasonId,
      kind: "base",
      market: "vn",
      initialCash: INITIAL_CASH,
      now: NOW,
    }),
  );
  await db
    .insertInto("season_entries")
    .values({ season_id: input.seasonId, user_id: input.userId, account_id: account.id, status: "active" })
    .execute();
  await db
    .insertInto("season_standings")
    .values({
      season_id: input.seasonId,
      date: input.date,
      user_id: input.userId,
      account_id: account.id,
      rank: 1,
      twr: "0.10",
      max_drawdown: "0.02",
      fill_count: 5,
      symbol_count: 3,
      eligible: true,
    })
    .execute();
}

async function standingsOf(seasonId: string) {
  return db
    .selectFrom("season_standings")
    .select(["user_id", "account_id", "rank"])
    .where("season_id", "=", seasonId)
    .execute();
}

async function cleanup(): Promise<void> {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("seasons").where("name", "like", `${SEASON_PREFIX}%`).execute();
}

beforeEach(cleanup);

afterAll(async () => {
  await cleanup();
  await redis.quit();
  await closeDb(db);
});

describe("purge-deleted-users (BR-05)", () => {
  it("hard-deletes users soft-deleted 7 days + 1 s ago and keeps those deleted 6 days ago or not at all", async () => {
    const due = await createUser("due", PURGED_AT);
    const recent = await createUser("recent", new Date(NOW.getTime() - STILL_RETAINED_DAYS * DAY_MS));
    const active = await createUser("active", null);

    const result = await purge();

    expect(result).toMatchObject({ job: "purge-deleted-users", tradingDate: TRADING_DATE, status: "success" });
    expect(result.rows).toBeGreaterThanOrEqual(1);
    expect(await userExists(due)).toBe(false);
    expect(await userExists(recent)).toBe(true);
    expect(await userExists(active)).toBe(true);
  });

  it("removes a user whose paper account has ledger activity", async () => {
    const userId = await createUser("ledger", PURGED_AT);
    await ensureBaseAccount(db, { userId, now: NOW });

    await purge();

    expect(await userExists(userId)).toBe(false);
    const accounts = await db.selectFrom("paper_accounts").select("id").where("user_id", "=", userId).execute();
    expect(accounts).toEqual([]);
  });

  it("anonymises standings of finished seasons and deletes those of running or cancelled seasons", async () => {
    const userId = await createUser("competitor", PURGED_AT);
    const finished = await insertSeason({ name: "finished", startsOn: "2030-09-02", endsOn: "2030-09-27" });
    const running = await insertSeason({ name: "running", startsOn: "2030-10-01", endsOn: "2030-10-31" });
    const cancelled = await insertSeason({ name: "cancelled", startsOn: "2030-09-02", endsOn: "2030-09-27" });
    await db.updateTable("seasons").set({ cancelled_at: NOW }).where("id", "=", cancelled).execute();
    await enterWithStanding({ seasonId: finished, userId, date: "2030-09-27" });
    await enterWithStanding({ seasonId: running, userId, date: "2030-10-18" });
    await enterWithStanding({ seasonId: cancelled, userId, date: "2030-09-27" });

    const result = await purge();

    expect(await userExists(userId)).toBe(false);
    expect(await standingsOf(finished)).toEqual([{ user_id: null, account_id: null, rank: 1 }]);
    expect(await standingsOf(running)).toEqual([]);
    expect(await standingsOf(cancelled)).toEqual([]);
    expect(result.detail).toMatchObject({ standingsDropped: 2 });
  });
});
