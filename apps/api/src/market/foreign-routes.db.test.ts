import type { ForeignFlow, ForeignTopResponse } from "@gemtrade/contracts";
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
const PREFIX = "WFRN";
const [BUYER, SELLER, QUIET] = [`${PREFIX}A`, `${PREFIX}B`, `${PREFIX}C`] as const;
const NOW = new Date("2030-03-08T10:02:00+07:00");
const YESTERDAY_TS = new Date("2030-03-07T14:45:00+07:00").getTime();
const TOO_MANY = 101;
const HTTP = { ok: 200, badRequest: 400 } as const;
const BILLION = 1_000_000_000;
const BN = { two: 2_000_000_000, three: 3_000_000_000, four: 4_000_000_000, five: 5_000_000_000, nine: 9_000_000_000 } as const;
const MINUS_TWO_BN = -BN.two;
const DAY_BEFORE = "2030-03-06";
const LAST_DAY = "2030-03-07";

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let current = NOW;
// The top ranking caches snapshots for 15 s; tests step past it instead of rebuilding the app.
const PAST_TOP_CACHE_MS = 16_000;

function flow(symbol: string, netValue: number, ts = NOW.getTime()): ForeignFlow {
  const buyValue = Math.max(netValue, 0) + BILLION;
  const sellValue = buyValue - netValue;
  return { symbol, ts, buyVolume: 30_000, buyValue, sellVolume: 10_000, sellValue, netVolume: 20_000, netValue, roomRemaining: 438_460_750 };
}

async function store(item: ForeignFlow): Promise<void> {
  await redis.hset(`foreign:${item.symbol}`, { ts: String(item.ts), json: JSON.stringify(item) });
}

async function get(url: string) {
  return app.inject({ method: "GET", url: `${API_PREFIX}${url}` });
}

async function wipeDaily(): Promise<void> {
  await db.deleteFrom("foreign_flows_daily").where("symbol", "like", `${PREFIX}%`).execute();
}

function ours(items: readonly ForeignFlow[]): string[] {
  return items.map((item) => item.symbol).filter((symbol) => symbol.startsWith(PREFIX));
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await wipeDaily();
  await deleteTestInstruments(db, PREFIX);
  for (const symbol of [BUYER, SELLER, QUIET]) await createTestInstrument(db, { symbol, exchange: "HOSE", kind: "stock" });
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => current, marketClock: () => current, appOrigin: "http://app.test" });
  await app.ready();
});

beforeEach(async () => {
  current = NOW;
  await redis.flushdb();
  await wipeDaily();
});

afterAll(async () => {
  await app.close();
  await wipeDaily();
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("GET /market/foreign/latest (F-23, R6)", () => {
  it("returns the stored snapshots, omits missing and malformed ones", async () => {
    await store(flow(BUYER, BILLION));
    await store(flow(SELLER, -BILLION));
    await redis.hset(`foreign:${QUIET}`, { ts: "1", json: "{not json" });
    // A key of the wrong type answers WRONGTYPE inside the pipeline; it must be skipped, not fail the request.
    await redis.set(`foreign:${PREFIX}W`, "not-a-hash");
    const res = await get(`/market/foreign/latest?symbols=${BUYER},${SELLER},${QUIET},${PREFIX}W,${PREFIX}Z`);
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json<{ items: ForeignFlow[] }>().items.map((item) => item.symbol)).toEqual([BUYER, SELLER]);
  });

  it("leaves out a snapshot from an earlier VN day, so the board never shows Friday's net as today's", async () => {
    await store(flow(BUYER, BILLION));
    await store(flow(SELLER, -BILLION, YESTERDAY_TS));
    const res = await get(`/market/foreign/latest?symbols=${BUYER},${SELLER}`);
    expect(res.json<{ items: ForeignFlow[] }>().items.map((item) => item.symbol)).toEqual([BUYER]);
  });

  it("refuses more than 100 symbols", async () => {
    const symbols = Array.from({ length: TOO_MANY }, (_, index) => `S${String(index)}`).join(",");
    const res = await get(`/market/foreign/latest?symbols=${symbols}`);
    expect(res.statusCode).toBe(HTTP.badRequest);
    expect(res.json()).toMatchObject({ code: "FOREIGN_TOO_MANY_SYMBOLS" });
  });
});

describe("GET /market/foreign/:symbol (F-23, BR-125)", () => {
  it("includes today's snapshot and the daily rows newest first", async () => {
    await store(flow(BUYER, BILLION));
    await db
      .insertInto("foreign_flows_daily")
      .values([
        { symbol: BUYER, date: DAY_BEFORE, buy_volume: 1, buy_value: BN.five, sell_volume: 2, sell_value: BN.two, room_remaining: null },
        { symbol: BUYER, date: LAST_DAY, buy_volume: 3, buy_value: BILLION, sell_volume: 4, sell_value: BN.three, room_remaining: 10 },
      ])
      .execute();
    const body = (await get(`/market/foreign/${BUYER}?days=30`)).json<{ intraday: ForeignFlow | null; days: { date: string; netValue: number; netVolume: number }[] }>();
    expect(body.intraday?.netValue).toBe(BILLION);
    expect(body.days.map((day) => [day.date, day.netValue, day.netVolume])).toEqual([
      [LAST_DAY, MINUS_TWO_BN, -1],
      [DAY_BEFORE, BN.three, -1],
    ]);
  });

  it("drops a snapshot from an earlier VN day and refuses days=200", async () => {
    await store(flow(BUYER, BILLION, YESTERDAY_TS));
    expect((await get(`/market/foreign/${BUYER}`)).json<{ intraday: unknown }>().intraday).toBeNull();
    expect((await get(`/market/foreign/${BUYER}?days=200`)).statusCode).toBe(HTTP.badRequest);
  });
});

describe("GET /market/foreign/top (F-23, BR-125)", () => {
  it("ranks today's snapshots: buy by net desc, sell by net asc, limit per side", async () => {
    await store(flow(BUYER, BN.three));
    await store(flow(QUIET, BILLION));
    await store(flow(SELLER, MINUS_TWO_BN));
    const res = await get("/market/foreign/top?limit=1");
    const body = res.json<ForeignTopResponse>();
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(body.source).toBe("intraday");
    expect(body.asOf).toBe("2030-03-08");
    expect(ours(body.buy)).toEqual([BUYER]);
    expect(ours(body.sell)).toEqual([SELLER]);
  });

  it("falls back to the latest daily date when no snapshot is from today", async () => {
    current = new Date(NOW.getTime() + PAST_TOP_CACHE_MS);
    await store(flow(BUYER, BILLION, YESTERDAY_TS));
    await db
      .insertInto("foreign_flows_daily")
      .values([
        { symbol: BUYER, date: LAST_DAY, buy_volume: 1, buy_value: BN.four, sell_volume: 1, sell_value: BILLION, room_remaining: null },
        { symbol: QUIET, date: LAST_DAY, buy_volume: 1, buy_value: BN.two, sell_volume: 1, sell_value: BILLION, room_remaining: null },
        { symbol: SELLER, date: LAST_DAY, buy_volume: 1, buy_value: BILLION, sell_volume: 1, sell_value: BN.three, room_remaining: null },
        { symbol: SELLER, date: DAY_BEFORE, buy_volume: 1, buy_value: BN.nine, sell_volume: 1, sell_value: BILLION, room_remaining: null },
      ])
      .execute();
    const res = await get("/market/foreign/top?limit=10");
    const body = res.json<ForeignTopResponse>();
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
    expect(body).toMatchObject({ source: "daily", asOf: LAST_DAY });
    expect(ours(body.buy)).toEqual([BUYER, QUIET]);
    expect(ours(body.sell)).toEqual([SELLER]);
  });
});

describe("Foreign international symbol isolation", () => {
  it("excludes US instruments from /market/foreign/top and returns empty foreign data for AAPL.US", async () => {
    current = new Date(current.getTime() + PAST_TOP_CACHE_MS);
    await db
      .insertInto("instruments")
      .values({ symbol: "AAPL.US", exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" })
      .onConflict((oc) => oc.column("symbol").doNothing())
      .execute();
    await store(flow("AAPL.US", BN.nine));
    try {
      const top = await get("/market/foreign/top?limit=10");
      expect(top.statusCode).toBe(HTTP.ok);
      expect(top.json<ForeignTopResponse>().buy.map((item) => item.symbol)).not.toContain("AAPL.US");

      await redis.del("foreign:AAPL.US");
      const history = await get("/market/foreign/AAPL.US");
      expect(history.statusCode).toBe(HTTP.ok);
      expect(history.json()).toEqual({ symbol: "AAPL.US", intraday: null, days: [] });
    } finally {
      await redis.del("foreign:AAPL.US");
      await db.deleteFrom("instruments").where("symbol", "=", "AAPL.US").execute();
    }
  });
});
