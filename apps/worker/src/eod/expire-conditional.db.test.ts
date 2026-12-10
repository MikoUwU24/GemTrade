import { closeDb, createDb, type DB } from "@gemtrade/db";
import {
  addTradingSessions,
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  insertConditionalOrders,
  loadRuleSet,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import type { Insertable } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL } from "../matcher/test-support.js";
import { createEodJobs } from "./jobs.js";

const DOMAIN = "wk-eod-cond.example";
const PREFIX = "WKEC";
const SYMBOL = `${PREFIX}1`;
const CREATED_DATE = "2030-03-04";
const HOLIDAY = "2030-03-12";
const NOW = new Date("2030-03-04T08:00:00.000Z");
const TTL_SESSIONS = 30;
const ID_SLICE = 8;
const DUE_AND_ORPHAN_ROWS = 2;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let accountId = "";

type ConditionalInsert = Insertable<DB["conditional_orders"]>;

function jobs() {
  return createEodJobs({
    db,
    redis,
    rules: (tradingDate) => loadRuleSet(db, tradingDate),
    now: () => NOW,
    log: silentLog,
    channels: { tradeOrders: "test:eod-cond:orders" },
  });
}

async function insertRow(overrides: Partial<ConditionalInsert>) {
  const [row] = await db.transaction().execute((trx) =>
    insertConditionalOrders(trx, [
      {
        account_id: accountId,
        client_request_id: `eod-${crypto.randomUUID().slice(0, ID_SLICE)}`,
        symbol: SYMBOL,
        kind: "stop_loss",
        trigger_price: 44_000,
        order_type: "MKT",
        qty: 100,
        created_at: NOW,
        eligible_from: NOW,
        expires_on: "2030-12-31",
        ...overrides,
      },
    ]),
  );
  return row!;
}

async function statusOf(id: string) {
  return db
    .selectFrom("conditional_orders")
    .select(["status", "cancel_reason"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await db.deleteFrom("trading_calendar").where("date", "=", HOLIDAY).execute();
  await db.insertInto("trading_calendar").values({ date: HOLIDAY, is_trading_day: false, source: "test" }).execute();
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  const userId = await createVerifiedTestUser(db, `u@${DOMAIN}`);
  accountId = (await ensureBaseAccount(db, { userId, now: NOW })).id;
});

afterAll(async () => {
  await db.deleteFrom("trading_calendar").where("date", "=", HOLIDAY).execute();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("expire-conditional-orders job (BR-137)", () => {
  it("keeps a row created 2030-03-04 active on its 30th session (holiday inside) and expires it the session after (RF7 part 2)", async () => {
    const expiresOn = await addTradingSessions(db, { from: CREATED_DATE, sessions: TTL_SESSIONS });
    const row = await insertRow({ expires_on: expiresOn });

    await jobs()["expire-conditional-orders"](expiresOn);
    expect(expiresOn).toBe("2030-04-16");
    expect((await statusOf(row.id)).status).toBe("active");

    const nextSession = await addTradingSessions(db, { from: expiresOn, sessions: 1 });
    await jobs()["expire-conditional-orders"](nextSession);
    expect((await statusOf(row.id)).status).toBe("expired");
  });
});

describe("expire-conditional-orders job rerun", () => {
  it("expires due rows, cancels orphaned children, and a rerun on the same date reports rows 0", async () => {
    const due = await insertRow({ expires_on: "2030-05-01" });
    const parentId = crypto.randomUUID();
    await db
      .insertInto("orders")
      .values({
        id: parentId,
        account_id: accountId,
        client_order_id: `eod-parent-${parentId.slice(0, ID_SLICE)}`,
        symbol: SYMBOL,
        market: "HOSE",
        side: "buy",
        type: "LO",
        qty: 100,
        limit_price: 44_500,
        hold_price: 44_500,
        held_cash_remaining: 0,
        request_fingerprint: "test",
        placed_at: NOW,
        eligible_from: NOW,
        trading_date: CREATED_DATE,
        status: "cancelled",
      })
      .execute();
    const orphan = await insertRow({ parent_order_id: parentId });

    const first = await jobs()["expire-conditional-orders"]("2030-05-02");
    const second = await jobs()["expire-conditional-orders"]("2030-05-02");

    expect(first).toMatchObject({ job: "expire-conditional-orders", status: "success" });
    expect(first.detail).toMatchObject({ expired: expect.any(Number), orphansCancelled: 1 });
    expect(first.rows).toBeGreaterThanOrEqual(DUE_AND_ORPHAN_ROWS);
    expect(second).toEqual({
      job: "expire-conditional-orders",
      tradingDate: "2030-05-02",
      status: "success",
      rows: 0,
      detail: { expired: 0, orphansCancelled: 0 },
    });
    expect((await statusOf(due.id)).status).toBe("expired");
    expect(await statusOf(orphan.id)).toEqual({ status: "cancelled", cancel_reason: "parent_unfilled" });
  });
});
