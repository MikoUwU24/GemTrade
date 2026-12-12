import type { TimeSalesRow } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createTestInstrument, deleteTestInstruments } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeMailer, inertSubscriber } from "../auth/test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const SYMBOL = "WTRDA";
const NOW = new Date("2030-03-08T10:02:00+07:00"); // Friday
const TODAY = "2030-03-08";
const HOLIDAY = "2030-03-07";
const PREVIOUS = "2030-03-06";
const CALENDAR = [
  { date: PREVIOUS, is_trading_day: true, source: "test" },
  { date: HOLIDAY, is_trading_day: false, source: "test" },
  { date: TODAY, is_trading_day: true, source: "test" },
];
const T0 = NOW.getTime();
const HTTP_OK = 200;
const BOUGHT: TimeSalesRow = { ts: T0, price: 47_600, volume: 100, side: "B" };
const UNKNOWN: TimeSalesRow = { ts: T0 + 1, price: 47_650, volume: 200, side: "U" };
const SOLD: TimeSalesRow = { ts: T0, price: 47_000, volume: 10, side: "S" };
const ODD: TimeSalesRow = { ts: T0, price: 1, volume: 1, side: "B" };
const entry = (row: TimeSalesRow): string => JSON.stringify([row.ts, row.price, row.volume, row.side]);

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;

async function get(url: string) {
  return app.inject({ method: "GET", url: `${API_PREFIX}${url}` });
}

/** The processor LPUSHes in arrival order, so the newest trade is at the head. */
async function push(date: string, entries: readonly string[]): Promise<void> {
  await redis.lpush(`trades:${SYMBOL}:${date}`, ...entries);
}

async function wipeCalendar(): Promise<void> {
  await db.deleteFrom("trading_calendar").where("date", "in", CALENDAR.map((row) => row.date)).execute();
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestInstruments(db, SYMBOL);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await wipeCalendar();
  await db.insertInto("trading_calendar").values(CALENDAR).execute();
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => NOW, marketClock: () => NOW, appOrigin: "http://app.test" });
  await app.ready();
});

beforeEach(async () => {
  await redis.flushdb();
});

afterAll(async () => {
  await app.close();
  await wipeCalendar();
  await deleteTestInstruments(db, SYMBOL);
  await redis.quit();
  await closeDb(db);
});

describe("GET /market/trades/:symbol (F-23, BR-126, BR-127)", () => {
  it("returns today's trades newest first and skips a malformed entry", async () => {
    await push(TODAY, [entry(BOUGHT), "not-json", entry(UNKNOWN)]);
    const res = await get(`/market/trades/${SYMBOL}`);
    expect(res.statusCode).toBe(HTTP_OK);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json<{ session: string; date: string; rows: TimeSalesRow[] }>()).toEqual({
      symbol: SYMBOL,
      session: "current",
      date: TODAY,
      rows: [UNKNOWN, BOUGHT],
    });
  });

  it("previous skips the holiday and reads the trading day before", async () => {
    await push(PREVIOUS, [entry(SOLD)]);
    await push(HOLIDAY, [entry(ODD)]);
    const body = (await get(`/market/trades/${SYMBOL}?session=previous`)).json<{ session: string; date: string; rows: TimeSalesRow[] }>();
    expect(body).toMatchObject({ session: "previous", date: PREVIOUS });
    expect(body.rows).toEqual([SOLD]);
  });

  it("previous is empty, not today's tape, when the calendar has no earlier trading day", async () => {
    await push(TODAY, [entry(BOUGHT)]);
    await db.deleteFrom("trading_calendar").where("date", "=", PREVIOUS).execute();
    try {
      const body = (await get(`/market/trades/${SYMBOL}?session=previous`)).json<{ session: string; rows: TimeSalesRow[] }>();
      expect(body).toMatchObject({ session: "previous", rows: [] });
    } finally {
      await db.insertInto("trading_calendar").values(CALENDAR[0] ?? []).execute();
    }
  });

  it("answers an empty list, never 404, when nothing traded", async () => {
    const res = await get(`/market/trades/${SYMBOL}`);
    expect(res.statusCode).toBe(HTTP_OK);
    expect(res.json<{ rows: unknown[]; date: string }>()).toMatchObject({ rows: [], date: TODAY });
  });
});
