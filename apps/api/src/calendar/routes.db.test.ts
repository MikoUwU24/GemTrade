import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  postJournal,
} from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-calendar.example";
const PREFIX = "CAL";
const HELD = `${PREFIX}HLD`;
const WATCHED = `${PREFIX}WAT`;
const OTHER = `${PREFIX}OTH`;
const CW = `${PREFIX}CW1`;
const HOLIDAY = "2030-03-14";
const SATURDAY_CLOSED = "2030-03-16";
const NOW = new Date("2030-03-04T03:00:00.000Z");
const MARCH = "from=2030-03-01&to=2030-03-31";
const HTTP = { ok: 200, unauthorized: 401, unprocessable: 422 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let cookie = "";

interface EventDto {
  readonly date: string;
  readonly kind: string;
  readonly symbol: string | null;
  readonly title: string;
}

async function events(query: string, withCookie = false): Promise<{ status: number; body: { events?: EventDto[]; code?: string } }> {
  const res = await app.inject({
    method: "GET",
    url: `${API_PREFIX}/calendar/events?${query}`,
    headers: { origin: APP_ORIGIN, ...(withCookie ? { cookie } : {}) },
  });
  return { status: res.statusCode, body: res.json() };
}

async function seedUser(): Promise<void> {
  const userId = await createVerifiedTestUser(db, `cal@${DOMAIN}`);
  const token = `tok-cal-${String(Date.now())}`;
  await db
    .insertInto("sessions")
    .values({ user_id: userId, token_hash: hashToken(token), last_seen_at: NOW, created_at: NOW, ip: "10.0.0.1" })
    .execute();
  cookie = `gt_session=${token}`;
  const accountId = (await ensureBaseAccount(db, { userId, now: NOW })).id;
  await db.transaction().execute((trx) =>
    postJournal(trx, {
      accountId,
      kind: "account_open",
      refType: "account",
      refId: accountId,
      tradingDate: "2030-03-04",
      occurredAt: NOW,
      idempotencyKey: `cal-seed:${accountId}`,
      postings: [
        { accountId, bucket: "sec.available", unit: HELD, amount: 100, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: HELD, amount: -100, availableOn: null },
      ],
    }),
  );
  const watchlist = await db.insertInto("watchlists").values({ user_id: userId, name: "Theo dõi" }).returning("id").executeTakeFirstOrThrow();
  await db.insertInto("watchlist_items").values({ watchlist_id: watchlist.id, symbol: WATCHED, position: 0 }).execute();
}

async function seedEvents(): Promise<void> {
  for (const symbol of [HELD, WATCHED, OTHER]) await createTestInstrument(db, { symbol, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: CW, exchange: "HOSE", kind: "cw" });
  await db
    .insertInto("corporate_actions")
    .values([
      { symbol: HELD, kind: "cash_dividend", ex_date: "2030-03-11", record_date: "2030-03-12", payment_date: "2030-03-25", cash_per_share: 1_000, status: "confirmed", source: "dnse" },
      { symbol: WATCHED, kind: "bonus_shares", ex_date: "2030-03-20", ratio_numerator: 1, ratio_denominator: 10, status: "single_source", source: "dnse" },
      { symbol: OTHER, kind: "cash_dividend", ex_date: "2030-03-21", cash_per_share: 500, status: "conflict", source: "dnse" },
    ])
    .execute();
  await db
    .insertInto("cw_details")
    .values({ symbol: CW, underlying: OTHER, issuer: "TEST", exercise_price: 40_000, conversion_ratio: "2", last_trading_date: "2030-03-27", maturity_date: "2030-04-02" })
    .execute();
  await db
    .insertInto("trading_calendar")
    .values([
      { market: "vn", date: HOLIDAY, is_trading_day: false, source: "test" },
      { market: "vn", date: SATURDAY_CLOSED, is_trading_day: false, source: "test" },
    ])
    .onConflict((oc) => oc.columns(["market", "date"]).doNothing())
    .execute();
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await seedEvents();
  const clock = new FakeClock(NOW);
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => clock.now(), marketClock: () => clock.now(), appOrigin: APP_ORIGIN });
  await app.ready();
  await seedUser();
});

afterAll(async () => {
  await app.close();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await db.deleteFrom("trading_calendar").where("source", "=", "test").where("date", "in", [HOLIDAY, SATURDAY_CLOSED]).execute();
  await redis.quit();
  await closeDb(db);
});

describe("VN calendar market isolation", () => {
  it("keeps US dividends, splits and closed days out of the VN calendar and mixed watchlists", async () => {
    const usStock = `${PREFIX}EQ.US`;
    const usClosure = "2030-03-18";
    const source = "api-calendar-us-test";
    const list = await db.selectFrom("watchlists")
      .innerJoin("users", "users.id", "watchlists.user_id")
      .select("watchlists.id")
      .where("users.email", "=", `cal@${DOMAIN}`)
      .executeTakeFirstOrThrow();
    try {
      await db.insertInto("instruments").values({
        symbol: usStock, exchange: "NYSE", kind: "stock", price_scale: 2, market: "us", currency: "USD",
      }).execute();
      await db.insertInto("watchlist_items").values({ watchlist_id: list.id, symbol: usStock, position: 1 }).execute();
      await db.insertInto("trading_calendar").values({ market: "us", date: usClosure, is_trading_day: false, source }).execute();
      await db.insertInto("corporate_actions").values([
        { symbol: usStock, kind: "cash_dividend", ex_date: "2030-03-12", payment_date: "2030-03-19", cash_per_share: 27, status: "confirmed", source: "yahoo" },
        { symbol: usStock, kind: "split", ex_date: "2030-03-20", ratio_numerator: 4, ratio_denominator: 1, status: "single_source", source: "yahoo" },
      ]).execute();

      for (const result of [await events(MARCH), await events(`${MARCH}&scope=watchlist`, true)]) {
        expect(result.status).toBe(HTTP.ok);
        expect(result.body.events).toContainEqual(expect.objectContaining({ symbol: WATCHED, kind: "ex_date" }));
        expect(result.body.events).toContainEqual(expect.objectContaining({ date: HOLIDAY, kind: "holiday" }));
        expect(result.body.events).not.toContainEqual(expect.objectContaining({ symbol: usStock }));
        expect(result.body.events).not.toContainEqual(expect.objectContaining({ date: usClosure, kind: "holiday" }));
      }
    } finally {
      await db.deleteFrom("trading_calendar").where("market", "=", "us").where("source", "=", source).execute();
      await db.deleteFrom("watchlist_items").where("watchlist_id", "=", list.id).where("symbol", "=", usStock).execute();
      await deleteTestInstruments(db, usStock);
    }
  });
});

describe("GET /calendar/events (F-24, BR-128)", () => {
  it("refuses a range over 62 days or reversed with 422 CALENDAR_RANGE_INVALID", async () => {
    const tooLong = await events("from=2030-03-01&to=2030-05-02");
    const reversed = await events("from=2030-03-31&to=2030-03-01");
    expect([tooLong.status, reversed.status]).toEqual([HTTP.unprocessable, HTTP.unprocessable]);
    expect(tooLong.body.code).toBe("CALENDAR_RANGE_INVALID");
  });

  it("lists every event in scope all, sorted by date; a conflicting action and the Saturday row are absent", async () => {
    const { status, body } = await events(MARCH);
    const ours = (body.events ?? []).filter((event) => event.symbol === null ? event.date === HOLIDAY : event.symbol.startsWith(PREFIX));

    expect(status).toBe(HTTP.ok);
    expect(ours.map((event) => [event.date, event.kind, event.symbol])).toEqual([
      ["2030-03-11", "ex_date", HELD],
      ["2030-03-12", "record_date", HELD],
      [HOLIDAY, "holiday", null],
      ["2030-03-20", "ex_date", WATCHED],
      ["2030-03-25", "payment_date", HELD],
      ["2030-03-27", "cw_last_trading", CW],
    ]);
    expect(ours[0]!.title).toBe(`${HELD} giao dịch không hưởng quyền cổ tức 1.000 đ/cp`);
    expect((body.events ?? []).some((event) => event.symbol === OTHER)).toBe(false);
    expect((body.events ?? []).some((event) => event.date === SATURDAY_CLOSED)).toBe(false);
  });

  it("scope holdings returns only held symbols plus holidays", async () => {
    const { body } = await events(`${MARCH}&scope=holdings`, true);
    expect(new Set((body.events ?? []).map((event) => event.symbol))).toEqual(new Set([HELD, null]));
  });

  it("scope watchlist returns watched symbols plus holidays, and needs a session (401)", async () => {
    const signedIn = await events(`${MARCH}&scope=watchlist`, true);
    const anonymous = await events(`${MARCH}&scope=watchlist`);
    expect(new Set((signedIn.body.events ?? []).map((event) => event.symbol))).toEqual(new Set([WATCHED, null]));
    expect(anonymous.status).toBe(HTTP.unauthorized);
  });
});
