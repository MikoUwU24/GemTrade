import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { closeDb, createDb, type DB } from "@gemtrade/db";
import { createVerifiedTestUser, deleteTestUsers, loadRuleSet } from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  silentLog,
  TEST_DATABASE_URL,
  TEST_VALKEY_DB,
  TEST_VALKEY_URL,
  waitForSubscriber,
  waitUntil,
} from "../matcher/test-support.js";
import { runScreenDiff } from "./screen-diff.js";

const FIXTURE_DDL_PATH = fileURLToPath(
  new URL("../../../api/test-fixtures/gold-screener-snapshot.sql", import.meta.url),
);

const DOMAIN = "wk-screen-diff.example";
const JOB_NAME = "screen-diff";
const PREV_DATE = "2030-04-01";
const CURR_DATE = "2030-04-02";
const NOW_AT = new Date("2030-04-02T13:30:00.000Z");
const PE_THRESHOLD = 12;
const LOW_PE = 8;
const HIGH_PE = 20;
const PRICE_DEFAULT = 50_000;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);

const VALUE_SCREEN_QUERY = {
  conditions: [{ field: "pe", op: "lt", value: PE_THRESHOLD }],
  sort: { field: "pe", direction: "asc" },
};

interface HistorySeed {
  readonly asOf: string;
  readonly symbol: string;
  readonly pe: number;
}

async function createHistoryFixture(database: Kysely<DB>): Promise<void> {
  const ddl = await readFile(FIXTURE_DDL_PATH, "utf8");
  await sql`CREATE SCHEMA IF NOT EXISTS gold`.execute(database);
  await sql`DROP TABLE IF EXISTS gold.screener_snapshot_history`.execute(database);
  await sql`DROP TABLE IF EXISTS gold.screener_snapshot`.execute(database);
  await sql.raw(ddl).execute(database);
}

async function seedHistory(database: Kysely<DB>, rows: readonly HistorySeed[]): Promise<void> {
  if (rows.length === 0) return;
  for (const row of rows) {
    const epsTtm = PRICE_DEFAULT / row.pe;
    await sql`
      INSERT INTO gold.screener_snapshot_history (
        as_of, symbol, exchange, kind, price_date, price, eps_ttm, pe
      )
      VALUES (
        ${row.asOf}, ${row.symbol}, 'HOSE', 'stock', ${row.asOf}, ${PRICE_DEFAULT}, ${epsTtm}, ${row.pe}
      )
    `.execute(database);
  }
}

function makeDeps() {
  return {
    db,
    redis,
    rules: (tradingDate: string) => loadRuleSet(db, tradingDate),
    now: () => NOW_AT,
    log: silentLog,
    channels: { tradeOrders: "test:screen-diff:orders" },
  };
}

async function insertSavedScreen(input: {
  readonly userId: string;
  readonly name: string;
  readonly query: unknown;
  readonly notifyOnChange: boolean;
}): Promise<string> {
  const row = await db
    .insertInto("saved_screens")
    .values({
      user_id: input.userId,
      name: input.name,
      query: JSON.stringify(input.query),
      notify_on_change: input.notifyOnChange,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await createHistoryFixture(db);
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
  await sql`DELETE FROM gold.screener_snapshot_history`.execute(db);
  await redis.flushdb();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await sql`DROP TABLE IF EXISTS gold.screener_snapshot_history`.execute(db);
  await sql`DROP TABLE IF EXISTS gold.screener_snapshot`.execute(db);
  await redis.quit();
  await closeDb(db);
});

async function subscribeUserEvents(userId: string): Promise<{
  readonly events: unknown[];
  readonly close: () => Promise<void>;
}> {
  const subscriber = new Redis(TEST_VALKEY_URL);
  const events: unknown[] = [];
  const channel = `user:${userId}`;
  subscriber.on("message", (_ch, message) => {
    events.push(JSON.parse(message));
  });
  await subscriber.subscribe(channel);
  await waitForSubscriber(redis, channel);
  return {
    events,
    close: async () => {
      await subscriber.unsubscribe(channel);
      await subscriber.quit();
    },
  };
}

describe("runScreenDiff notifications (BR-84, P6.4)", () => {
  it("creates 1 screen_changed notification with exact entered/exited and publishes live event", async () => {
    const userId = await createVerifiedTestUser(db, `diff1@${DOMAIN}`);
    const screenId = await insertSavedScreen({ userId, name: "P/E thấp", query: VALUE_SCREEN_QUERY, notifyOnChange: true });
    await seedHistory(db, [
      { asOf: PREV_DATE, symbol: "AAA", pe: LOW_PE },
      { asOf: PREV_DATE, symbol: "BBB", pe: LOW_PE },
      { asOf: PREV_DATE, symbol: "CCC", pe: HIGH_PE },
      { asOf: CURR_DATE, symbol: "AAA", pe: LOW_PE },
      { asOf: CURR_DATE, symbol: "BBB", pe: HIGH_PE },
      { asOf: CURR_DATE, symbol: "CCC", pe: LOW_PE },
      { asOf: CURR_DATE, symbol: "DDD", pe: LOW_PE },
    ]);

    const sub = await subscribeUserEvents(userId);
    try {
      const result = await runScreenDiff(makeDeps(), CURR_DATE);
      expect(result).toEqual({
        job: JOB_NAME,
        tradingDate: CURR_DATE,
        status: "success",
        rows: 1,
        detail: { asOf: CURR_DATE, previousAsOf: PREV_DATE, screensChecked: 1, notificationsSent: 1 },
      });

      const notifications = await db.selectFrom("notifications").selectAll().where("user_id", "=", userId).execute();
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        user_id: userId,
        type: "screen_changed",
        dedupe_key: `screen:${screenId}:${CURR_DATE}`,
        payload: {
          screenId,
          screenName: "P/E thấp",
          asOf: CURR_DATE,
          entered: ["CCC", "DDD"],
          exited: ["BBB"],
          enteredCount: 2,
          exitedCount: 1,
        },
      });

      await waitUntil(async () => sub.events.length > 0, "screen_changed live notification event");
      expect(sub.events).toContainEqual({ evt: "notification", id: notifications[0]?.id, type: "screen_changed" });
    } finally {
      await sub.close();
    }
  });
});

describe("runScreenDiff no-op and dedupe (BR-84, P6.4)", () => {
  it("creates no notification when matching symbols did not change", async () => {
    const userId = await createVerifiedTestUser(db, `nodiff@${DOMAIN}`);
    await insertSavedScreen({ userId, name: "Ổn định", query: VALUE_SCREEN_QUERY, notifyOnChange: true });
    await seedHistory(db, [
      { asOf: PREV_DATE, symbol: "AAA", pe: LOW_PE },
      { asOf: CURR_DATE, symbol: "AAA", pe: LOW_PE },
    ]);

    const result = await runScreenDiff(makeDeps(), CURR_DATE);
    expect(result).toEqual({
      job: JOB_NAME,
      tradingDate: CURR_DATE,
      status: "success",
      rows: 0,
      detail: { asOf: CURR_DATE, previousAsOf: PREV_DATE, screensChecked: 1, notificationsSent: 0 },
    });
    const rows = await db.selectFrom("notifications").selectAll().where("user_id", "=", userId).execute();
    expect(rows).toHaveLength(0);
  });

  it("deduplicates when run twice for the same as_of", async () => {
    const userId = await createVerifiedTestUser(db, `dedupe@${DOMAIN}`);
    await insertSavedScreen({ userId, name: "Chống trùng", query: VALUE_SCREEN_QUERY, notifyOnChange: true });
    await seedHistory(db, [
      { asOf: PREV_DATE, symbol: "AAA", pe: HIGH_PE },
      { asOf: CURR_DATE, symbol: "AAA", pe: LOW_PE },
    ]);

    const first = await runScreenDiff(makeDeps(), CURR_DATE);
    const second = await runScreenDiff(makeDeps(), CURR_DATE);
    expect(first.rows).toBe(1);
    expect(second.rows).toBe(0);
    expect(second.detail).toMatchObject({ asOf: CURR_DATE, previousAsOf: PREV_DATE, screensChecked: 1, notificationsSent: 0 });
    const rows = await db.selectFrom("notifications").selectAll().where("user_id", "=", userId).execute();
    expect(rows).toHaveLength(1);
  });
});

describe("runScreenDiff skip conditions (BR-84, P6.4)", () => {
  it("skips with no_previous_snapshot when only 1 history date exists", async () => {
    const userId = await createVerifiedTestUser(db, `single@${DOMAIN}`);
    await insertSavedScreen({ userId, name: "Một phiên", query: VALUE_SCREEN_QUERY, notifyOnChange: true });
    await seedHistory(db, [{ asOf: CURR_DATE, symbol: "AAA", pe: LOW_PE }]);

    const result = await runScreenDiff(makeDeps(), CURR_DATE);
    expect(result).toEqual({
      job: JOB_NAME,
      tradingDate: CURR_DATE,
      status: "success",
      rows: 0,
      detail: {
        asOf: CURR_DATE,
        previousAsOf: null,
        screensChecked: 0,
        notificationsSent: 0,
        skipped: "no_previous_snapshot",
      },
    });
    const rows = await db.selectFrom("notifications").selectAll().where("user_id", "=", userId).execute();
    expect(rows).toHaveLength(0);
  });

  it("skips saved screens with notify_on_change = false", async () => {
    const userId = await createVerifiedTestUser(db, `muted@${DOMAIN}`);
    await insertSavedScreen({ userId, name: "Tắt thông báo", query: VALUE_SCREEN_QUERY, notifyOnChange: false });
    await seedHistory(db, [
      { asOf: PREV_DATE, symbol: "AAA", pe: HIGH_PE },
      { asOf: CURR_DATE, symbol: "AAA", pe: LOW_PE },
    ]);

    const result = await runScreenDiff(makeDeps(), CURR_DATE);
    expect(result).toEqual({
      job: JOB_NAME,
      tradingDate: CURR_DATE,
      status: "success",
      rows: 0,
      detail: { asOf: CURR_DATE, previousAsOf: PREV_DATE, screensChecked: 0, notificationsSent: 0 },
    });
    const rows = await db.selectFrom("notifications").selectAll().where("user_id", "=", userId).execute();
    expect(rows).toHaveLength(0);
  });
});

describe("runScreenDiff invalid query handling (BR-84, P6.4)", () => {
  it("skips invalid query JSON, counts detail.invalidScreens, and still processes valid screens", async () => {
    const userId = await createVerifiedTestUser(db, `invalid@${DOMAIN}`);
    await insertSavedScreen({
      userId,
      name: "Field cũ đã đổi tên",
      query: { conditions: [{ field: "renamed_legacy_field", op: "lt", value: PE_THRESHOLD }] },
      notifyOnChange: true,
    });
    await insertSavedScreen({ userId, name: "Bộ lọc hợp lệ", query: VALUE_SCREEN_QUERY, notifyOnChange: true });
    await seedHistory(db, [
      { asOf: PREV_DATE, symbol: "AAA", pe: HIGH_PE },
      { asOf: CURR_DATE, symbol: "AAA", pe: LOW_PE },
    ]);

    const result = await runScreenDiff(makeDeps(), CURR_DATE);
    expect(result).toEqual({
      job: JOB_NAME,
      tradingDate: CURR_DATE,
      status: "success",
      rows: 1,
      detail: {
        asOf: CURR_DATE,
        previousAsOf: PREV_DATE,
        screensChecked: 1,
        notificationsSent: 1,
        invalidScreens: 1,
      },
    });
    const rows = await db.selectFrom("notifications").selectAll().where("user_id", "=", userId).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({ screenName: "Bộ lọc hợp lệ" });
  });
});
