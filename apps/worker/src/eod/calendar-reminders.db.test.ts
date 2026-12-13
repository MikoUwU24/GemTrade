import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  loadRuleSet,
  postJournal,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MatcherDeps } from "../matcher/matcher-deps.js";
import { silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL } from "../matcher/test-support.js";
import { createEodJobs } from "./jobs.js";

const DOMAIN = "wk-cal-reminders.example";
const PREFIX = "WCR";
const HELD = `${PREFIX}HLD`;
const CW = `${PREFIX}CW`;
const CONFLICT = `${PREFIX}CFL`;
const FRIDAY = "2030-03-08";
const MONDAY = "2030-03-11";
const NOW = new Date("2030-03-08T09:00:00.000Z"); // 16:00 VN Friday, after the close
const SHARES = 100;
const HOLDER_REMINDERS = 2;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);

const deps = {
  db,
  redis,
  subscriber: redis,
  rules: (date: string) => loadRuleSet(db, date),
  now: () => NOW,
  marketClockMode: "live",
  log: silentLog,
  stream: "unused",
  group: "unused",
  consumer: "unused",
  blockMs: 0,
  graceMs: 0,
  channels: { tradeOrders: "unused", sysSession: "unused" },
} as unknown as MatcherDeps;

async function holderOf(name: string, symbols: readonly string[]): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const accountId = (await ensureBaseAccount(db, { userId, now: NOW })).id;
  for (const symbol of symbols) {
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId,
        kind: "account_open",
        refType: "account",
        refId: accountId,
        tradingDate: FRIDAY,
        occurredAt: NOW,
        idempotencyKey: `cal-rem:${accountId}:${symbol}`,
        postings: [
          { accountId, bucket: "sec.available", unit: symbol, amount: SHARES, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: symbol, amount: -SHARES, availableOn: null },
        ],
      }),
    );
  }
  return userId;
}

async function calendarNotifications(userId: string) {
  return db
    .selectFrom("notifications")
    .select(["type", "payload"])
    .where("user_id", "=", userId)
    .where("type", "=", "calendar_event")
    .orderBy("created_at")
    .execute();
}

let holderId = "";
let bystanderId = "";

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: HELD, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: CONFLICT, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: CW, exchange: "HOSE", kind: "cw" });
  await db
    .insertInto("corporate_actions")
    .values([
      { symbol: HELD, kind: "cash_dividend", ex_date: MONDAY, cash_per_share: 1_000, status: "confirmed", source: "dnse" },
      { symbol: CONFLICT, kind: "cash_dividend", ex_date: MONDAY, cash_per_share: 700, status: "conflict", source: "dnse" },
    ])
    .execute();
  await db
    .insertInto("cw_details")
    .values({ symbol: CW, underlying: HELD, issuer: "TEST", exercise_price: 40_000, conversion_ratio: "2", last_trading_date: MONDAY, maturity_date: "2030-03-15" })
    .execute();
  holderId = await holderOf("holder", [HELD, CW, CONFLICT]);
  bystanderId = await createVerifiedTestUser(db, `bystander@${DOMAIN}`);
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("VN calendar reminder market isolation", () => {
  it("skips US ex-dates even when a stale holding would qualify the user for a VN reminder", async () => {
    const vnStock = `${PREFIX}VN`;
    const usStock = `${PREFIX}EQ.US`;
    const tuesday = "2030-03-12";
    await createTestInstrument(db, { symbol: vnStock, exchange: "HOSE", kind: "stock" });
    await db.insertInto("instruments").values({
      symbol: usStock, exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD",
    }).execute();
    await db.insertInto("corporate_actions").values([
      { symbol: vnStock, kind: "cash_dividend", ex_date: tuesday, cash_per_share: 1_000, status: "confirmed", source: "dnse" },
      { symbol: usStock, kind: "cash_dividend", ex_date: tuesday, cash_per_share: 27, status: "confirmed", source: "yahoo" },
    ]).execute();
    const mixedHolder = await holderOf("mixed-calendar", [vnStock, usStock]);
    const job = createEodJobs({ ...deps, now: () => new Date("2030-03-11T09:00:00Z") })["calendar-reminders"];
    await job(MONDAY);
    await job(MONDAY);
    expect(await calendarNotifications(mixedHolder)).toEqual([
      { type: "calendar_event", payload: expect.objectContaining({ symbol: vnStock, kind: "ex_date", date: tuesday }) },
    ]);
  });
});

describe("calendar-reminders job (F-24, BR-129)", () => {
  it("reminds a holder on Friday of Monday's ex-date and CW last trading day; ignores conflicts and non-holders", async () => {
    const result = await createEodJobs(deps)["calendar-reminders"](FRIDAY);

    expect(result).toMatchObject({ job: "calendar-reminders", tradingDate: FRIDAY, status: "success" });
    expect(result.detail).toMatchObject({ nextSession: MONDAY });
    const sent = await calendarNotifications(holderId);
    expect(sent.map((row) => row.payload)).toEqual(
      expect.arrayContaining([
        { symbol: HELD, kind: "ex_date", date: MONDAY, title: `${HELD} giao dịch không hưởng quyền cổ tức 1.000 đ/cp` },
        { symbol: CW, kind: "cw_last_trading", date: MONDAY, title: `${CW} giao dịch cuối cùng` },
      ]),
    );
    expect(sent).toHaveLength(HOLDER_REMINDERS);
    expect(await calendarNotifications(bystanderId)).toHaveLength(0);
  });

  it("sends nothing new when rerun for the same trading date (RF10)", async () => {
    const rerun = await createEodJobs(deps)["calendar-reminders"](FRIDAY);

    expect(rerun.detail).toMatchObject({ notifications: 0 });
    expect(await calendarNotifications(holderId)).toHaveLength(HOLDER_REMINDERS);
  });
});
