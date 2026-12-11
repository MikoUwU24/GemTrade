import { randomUUID } from "node:crypto";

import { CSV_EXPORTS_PER_DAY } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createVerifiedTestUser, deleteTestUsers, ensurePersonalAccounts } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const DATABASE_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const VALKEY_DB = 15;
const ORIGIN = "http://app.test";
const DOMAIN = "s13-exports.example";
// 23:00 VN on 2030-03-08; one hour later is the next VN day.
const LATE_EVENING = new Date("2030-03-08T16:00:00.000Z");
const ONE_HOUR_MS = 3_600_000;
const SYSTEM_ACCOUNT_ID = "00000000-0000-0000-0000-000000000000";
const FORMULA_REF = "=cmd|' /C calc'!A0";
const HTTP = { ok: 200, notFound: 404, tooMany: 429 } as const;
const BOM = "\uFEFF";
const ACCOUNT_SHORT_LENGTH = 8;
const db = createDb(DATABASE_URL);
const redis = new Redis(VALKEY_URL);
const clock = new FakeClock(LATE_EVENING);
let app: FastifyInstance;

async function user(name: string) {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-${name}-${randomUUID()}`;
  await db.insertInto("sessions").values({ user_id: userId, token_hash: hashToken(token), last_seen_at: LATE_EVENING, created_at: LATE_EVENING, ip: "10.0.0.1" }).execute();
  const accounts = await ensurePersonalAccounts(db, { userId, now: LATE_EVENING });
  return { ...accounts, userId, cookie: `gt_session=${token}` };
}

function download(accountId: string, file: string, cookie: string) {
  return app.inject({ method: "GET", url: `${API_PREFIX}/accounts/${accountId}/exports/${file}`, headers: { cookie, origin: ORIGIN } });
}

async function seedFormulaJournal(accountId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const journal = await trx.insertInto("ledger_journals").values({
      account_id: accountId, kind: "account_open", ref_type: "account", ref_id: FORMULA_REF,
      trading_date: "2030-03-08", occurred_at: LATE_EVENING, idempotency_key: `s13-export-${randomUUID()}`,
    }).returning("id").executeTakeFirstOrThrow();
    await trx.insertInto("ledger_postings").values([
      { journal_id: journal.id, account_id: accountId, bucket: "cash.available", unit: "VND", amount: 1 },
      { journal_id: journal.id, account_id: SYSTEM_ACCOUNT_ID, bucket: "sys.capital", unit: "VND", amount: -1 },
    ]).execute();
  });
}

beforeAll(async () => {
  await redis.select(VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => clock.now(), marketClock: () => clock.now(), appOrigin: ORIGIN });
  await app.ready();
});

beforeEach(async () => { await redis.flushdb(); });

afterAll(async () => {
  await app.close();
  await deleteTestUsers(db, DOMAIN);
  await redis.quit();
  await closeDb(db);
});

describe("GET /accounts/:id/exports/:kind.csv", () => {
  it("streams a BOM, Vietnamese headers and an attachment name with the period", async () => {
    const owner = await user("headers");
    const response = await download(owner.base.id, "orders.csv", owner.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(response.headers["content-disposition"]).toBe(`attachment; filename="gemtrade-orders-${owner.base.id.slice(0, ACCOUNT_SHORT_LENGTH)}-p1.csv"`);
    expect(response.body).toBe(`${BOM}Mã lệnh,Mã CK,Mua/Bán,Loại,Giá đặt,KL,KL khớp,Trạng thái,Thời gian đặt (VN)\r\n`);
  });

  it("RF10: guards a formula-leading ledger reference", async () => {
    const owner = await user("formula");
    await seedFormulaJournal(owner.base.id);
    const response = await download(owner.base.id, "ledger.csv", owner.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.body).toContain(`,'${FORMULA_REF},`);
    expect(response.body).not.toContain(`,${FORMULA_REF},`);
  });

  it("RF9: the 11th export of a VN day is 429, per user, and the next VN day is allowed", async () => {
    const owner = await user("quota");
    const other = await user("quota-other");
    for (let attempt = 0; attempt < CSV_EXPORTS_PER_DAY; attempt += 1) {
      expect((await download(owner.base.id, "fills.csv", owner.cookie)).statusCode).toBe(HTTP.ok);
    }
    const blocked = await download(owner.base.id, "fills.csv", owner.cookie);
    expect(blocked.statusCode).toBe(HTTP.tooMany);
    expect(blocked.json()).toMatchObject({ code: "EXPORT_DAILY_LIMIT" });
    expect((await download(other.base.id, "fills.csv", other.cookie)).statusCode).toBe(HTTP.ok);
    clock.advance(ONE_HOUR_MS);
    try {
      expect((await download(owner.base.id, "fills.csv", owner.cookie)).statusCode).toBe(HTTP.ok);
    } finally {
      clock.advance(-ONE_HOUR_MS);
    }
  });

  it("a stranger's account is 404 and does not use the caller's slots", async () => {
    const owner = await user("victim");
    const stranger = await user("stranger");
    expect((await download(owner.base.id, "orders.csv", stranger.cookie)).statusCode).toBe(HTTP.notFound);
    const journal = await app.inject({ method: "GET", url: `${API_PREFIX}/accounts/${stranger.base.id}/journal`, headers: { cookie: stranger.cookie, origin: ORIGIN } });
    expect((journal.json() as { exportsLeftToday: number }).exportsLeftToday).toBe(CSV_EXPORTS_PER_DAY);
  });
});
