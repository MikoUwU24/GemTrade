import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import { buildApp } from "../app.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://localhost:5173";
const EMAIL_DOMAIN = "@market-test.example";

const FIXTURE_SYMBOLS = [
  "FPT",
  "FPTS",
  "VNINDEX",
  "VN30",
  "NEWCO",
  "AFPT",
  "FPTOLD",
  "CFPT2601",
  "41I1GC000",
  "41I1H1000",
  "UP10",
  "AAPL.US",
  "NVDA.US",
];
const HTTP = { ok: 200, badRequest: 400, notFound: 404 } as const;
const PROBLEM_JSON = /^application\/problem\+json/;

const INSTRUMENTS = [
  { symbol: "FPT", exchange: "HOSE", name: "FPT Corp", kind: "stock", price_scale: 0 },
  { symbol: "FPTS", exchange: "HOSE", name: "FPT Securities", kind: "stock", price_scale: 0 },
  { symbol: "VNINDEX", exchange: "INDEX", name: "VN-Index", kind: "index", price_scale: 2 },
  { symbol: "VN30", exchange: "INDEX", name: "VN30 Index", kind: "index", price_scale: 2 },
  { symbol: "NEWCO", exchange: "HOSE", name: null, kind: "stock", price_scale: 0 },
  {
    symbol: "FPTOLD",
    exchange: "HOSE",
    name: "Old FPT line",
    kind: "stock",
    price_scale: 0,
    status: "delisted",
  },
  { symbol: "CFPT2601", exchange: "HOSE", name: "CW Alpha 2601", kind: "cw", price_scale: 0 },
  { symbol: "41I1GC000", exchange: "HNX", name: "VN30F2612", kind: "future", price_scale: 1 },
  { symbol: "41I1H1000", exchange: "HNX", name: "VN30F2701", kind: "future", price_scale: 1 },
];

// Week of 2026-11-09 has a single session (Friday 13); week of 2026-11-16 has five.
// Closes for 16-20/11 match docs/superpowers/archive/data-foundation.md.
const FPT_BARS = [
  { date: "2026-11-13", open: 50_000, high: 50_500, low: 49_800, close: 50_200, volume: 2_000_000 },
  { date: "2026-11-16", open: 49_000, high: 49_800, low: 48_700, close: 49_400, volume: 3_000_000 },
  { date: "2026-11-17", open: 49_400, high: 49_500, low: 48_300, close: 48_500, volume: 4_000_000 },
  { date: "2026-11-18", open: 48_500, high: 48_600, low: 46_800, close: 46_950, volume: 5_000_000 },
  { date: "2026-11-19", open: 46_950, high: 47_200, low: 45_500, close: 45_700, volume: 6_000_000 },
  { date: "2026-11-20", open: 45_600, high: 46_000, low: 44_650, close: 45_000, volume: 15_670_800 },
  // Older than the 180-day compression horizon; compressed in beforeAll.
  { date: "2025-01-06", open: 100_000, high: 101_000, low: 99_000, close: 100_500, volume: 1_000_000 },
  { date: "2025-01-07", open: 100_500, high: 103_000, low: 100_000, close: 102_000, volume: 1_000_000 },
  { date: "2025-01-08", open: 102_000, high: 102_500, low: 98_000, close: 99_000, volume: 1_000_000 },
  { date: "2025-01-09", open: 99_000, high: 100_000, low: 97_500, close: 98_500, volume: 1_000_000 },
  { date: "2025-01-10", open: 98_500, high: 99_500, low: 98_000, close: 99_200, volume: 1_000_000 },
];

const MINUTE_1_MS = Date.parse("2026-11-24T02:15:00Z");
const MINUTE_2_MS = Date.parse("2026-11-24T02:16:00Z");
const MINUTE_3_MS = Date.parse("2026-11-24T02:30:00Z");
const BUCKET_15M_1_MS = Date.parse("2026-11-24T02:15:00Z");
const FIXTURE_15M_REFRESH_FROM = "2026-11-24T00:00:00Z";
const FIXTURE_15M_REFRESH_TO = "2026-11-25T00:00:00Z";
const BUCKET_15M_2_MS = Date.parse("2026-11-24T02:30:00Z");
const SESSION_PHASE_LAG_MS = 5000;
const QUOTE_DELAY_MS = 1200;

const FPT_1M_BARS = [
  { ts: new Date(MINUTE_1_MS), open: 45_000, high: 45_200, low: 44_900, close: 45_100, volume: 10_000 },
  { ts: new Date(MINUTE_2_MS), open: 45_100, high: 45_400, low: 45_000, close: 45_300, volume: 20_000 },
  { ts: new Date(MINUTE_3_MS), open: 45_300, high: 45_500, low: 45_200, close: 45_450, volume: 15_000 },
];

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let clock = new FakeClock(new Date("2026-11-24T03:00:00Z"));
let app: FastifyInstance;

async function deleteFixtures(): Promise<void> {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  // Other suites and Playwright E2E share gemtrade_test and leave watchlist/alert rows on FPT.
  await db.deleteFrom("watchlist_items").where("symbol", "in", FIXTURE_SYMBOLS).execute();
  await db.deleteFrom("alerts").where("symbol", "in", FIXTURE_SYMBOLS).execute();
  await db.deleteFrom("instrument_groups").where("symbol", "in", FIXTURE_SYMBOLS).execute();
  await db.deleteFrom("cw_details").where("symbol", "in", FIXTURE_SYMBOLS).execute();
  await db.deleteFrom("future_details").where("symbol", "in", FIXTURE_SYMBOLS).execute();
  await db.deleteFrom("reference_prices").where("symbol", "in", FIXTURE_SYMBOLS).execute();
  for (const table of ["indicators_daily", "ohlcv_1d_raw", "adjustment_events", "ohlcv_1d", "ohlcv_1m", "ohlcv_15m_delayed"] as const) {
    await db.deleteFrom(table).where("symbol", "in", FIXTURE_SYMBOLS).execute();
  }
  await db.deleteFrom("instruments").where("symbol", "in", FIXTURE_SYMBOLS).execute();
}

async function seedDerivativesAndGroups(): Promise<void> {
  await db
    .insertInto("cw_details")
    .values({
      symbol: "CFPT2601",
      underlying: "FPT",
      issuer: "SSI",
      exercise_price: 48_000,
      conversion_ratio: "4.0000",
      maturity_date: "2026-12-30",
      last_trading_date: "2026-12-28",
    })
    .execute();
  await db
    .insertInto("future_details")
    .values([
      {
        symbol: "41I1GC000",
        underlying_index: "VN30",
        contract_month: "2026-12-01",
        last_trading_date: "2026-12-17",
        multiplier: 100_000,
      },
      {
        symbol: "41I1H1000",
        underlying_index: "VN30",
        contract_month: "2027-01-01",
        last_trading_date: "2027-01-21",
        multiplier: 100_000,
      },
    ])
    .execute();
  await db
    .insertInto("instrument_groups")
    .values([
      { code: "VN30", symbol: "FPT" },
      { code: "VN30", symbol: "FPTS" },
    ])
    .execute();
}

async function seedFixtures(): Promise<void> {
  await db.insertInto("instruments").values(INSTRUMENTS).execute();
  await seedDerivativesAndGroups();
  await db
    .insertInto("ohlcv_1d")
    .values(
      FPT_BARS.map((bar) => ({ ...bar, symbol: "FPT", source: "api-db-test" })),
    )
    .execute();
  await db
    .insertInto("ohlcv_1m")
    .values([
      ...FPT_1M_BARS.map((bar) => ({ ...bar, symbol: "FPT" })),
      {
        symbol: "41I1GC000",
        ts: new Date(MINUTE_1_MS),
        open: 13_000,
        high: 13_050,
        low: 12_980,
        close: 13_020,
        volume: 500,
      },
    ])
    .execute();
  // The 1m fixtures sit below the cagg watermark once a policy has run, so real-time
  // aggregation does not cover them; materialize the fixture day explicitly.
  await sql`CALL refresh_continuous_aggregate('ohlcv_15m', ${FIXTURE_15M_REFRESH_FROM}::timestamptz, ${FIXTURE_15M_REFRESH_TO}::timestamptz)`.execute(db);
  await sql`
    SELECT compress_chunk(c, if_not_compressed => true)
    FROM show_chunks('ohlcv_1d', older_than => INTERVAL '180 days') c
  `.execute(db);
}

async function getJson(url: string, headers?: Record<string, string>) {
  const response = await app.inject({ method: "GET", url, ...(headers ? { headers } : {}) });
  return { response, body: response.json() };
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}; refusing to flush another db`);
  }
  await deleteFixtures();
  await seedFixtures();
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: clock.now, appOrigin: APP_ORIGIN });
  await app.ready();
});

beforeEach(async () => {
  await redis.flushdb();
  clock = new FakeClock(new Date("2026-11-24T03:00:00Z"));
});

afterAll(async () => {
  await app.close();
  await deleteFixtures();
  await redis.quit();
  await closeDb(db);
});

describe("GET /api/v1/bars daily", () => {
  it("returns daily bars for a lower-case symbol", async () => {
    const { response, body } = await getJson("/api/v1/bars?symbol=fpt");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(body).toMatchObject({ symbol: "FPT", priceScale: 0, timeframe: "1D" });
    expect(body.bars.at(-1)).toEqual({
      time: "2026-11-20",
      open: 45_600,
      high: 46_000,
      low: 44_650,
      close: 45_000,
      volume: 15_670_800,
    });
  });

});

describe("GET /api/v1/bars weekly and monthly", () => {
  it("aggregates a full week into one Monday-aligned bar", async () => {
    const { body } = await getJson("/api/v1/bars?symbol=FPT&tf=1W");
    expect(body.timeframe).toBe("1W");
    expect(body.bars.at(-1)).toEqual({
      time: "2026-11-16",
      open: 49_000,
      high: 49_800,
      low: 44_650,
      close: 45_000,
      volume: 33_670_800,
    });
  });

  it("uses the single session's open and close for a one-session week", async () => {
    const { body } = await getJson("/api/v1/bars?symbol=FPT&tf=1W");
    expect(body.bars.find((bar: { time: string }) => bar.time === "2026-11-09")).toEqual({
      time: "2026-11-09",
      open: 50_000,
      high: 50_500,
      low: 49_800,
      close: 50_200,
      volume: 2_000_000,
    });
  });

  it("aggregates months starting on the 1st", async () => {
    const { body } = await getJson("/api/v1/bars?symbol=FPT&tf=1M&limit=1");
    expect(body.bars).toEqual([
      {
        time: "2026-11-01",
        open: 50_000,
        high: 50_500,
        low: 44_650,
        close: 45_000,
        volume: 35_670_800,
      },
    ]);
  });

});

describe("GET /api/v1/bars limit and to", () => {
  it("returns the latest `limit` bars in ascending order", async () => {
    const { body } = await getJson("/api/v1/bars?symbol=FPT&limit=2");
    expect(body.bars.map((bar: { time: string }) => bar.time)).toEqual([
      "2026-11-19",
      "2026-11-20",
    ]);
  });

  it("stops at `to`", async () => {
    const { body } = await getJson("/api/v1/bars?symbol=FPT&to=2026-11-18");
    expect(body.bars.at(-1).time).toBe("2026-11-18");
  });

});

describe("GET /api/v1/bars errors and edge cases", () => {
  it("answers 404 problem+json for an unknown symbol", async () => {
    const { response, body } = await getJson("/api/v1/bars?symbol=XYZ");
    expect(response.statusCode).toBe(HTTP.notFound);
    expect(response.headers["content-type"]).toMatch(PROBLEM_JSON);
    expect(body).toMatchObject({ status: HTTP.notFound, code: "INSTRUMENT_NOT_FOUND" });
  });

  it("answers 200 with no bars for a known symbol without history", async () => {
    const { response, body } = await getJson("/api/v1/bars?symbol=NEWCO");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(body.bars).toEqual([]);
  });

  it.each([
    "tf=2m",
    "limit=0",
    "limit=99999",
    "to=2026-13-01",
    "from=not-a-timestamp",
  ])("answers 400 VALIDATION_FAILED for %s", async (badParameter) => {
    const { response, body } = await getJson(`/api/v1/bars?symbol=FPT&${badParameter}`);
    expect(response.statusCode).toBe(HTTP.badRequest);
    expect(response.headers["content-type"]).toMatch(PROBLEM_JSON);
    expect(body).toMatchObject({ status: HTTP.badRequest, code: "VALIDATION_FAILED" });
  });

});

describe("GET /api/v1/bars intraday", () => {
  it("returns 1m bars ascending filtered by from=<ms>", async () => {
    const { response, body } = await getJson(`/api/v1/bars?symbol=FPT&tf=1m&from=${MINUTE_2_MS}`);
    expect(response.statusCode).toBe(HTTP.ok);
    expect(body).toMatchObject({ symbol: "FPT", priceScale: 0, timeframe: "1m" });
    expect(body.bars).toEqual([
      { time: String(MINUTE_2_MS), open: 45_100, high: 45_400, low: 45_000, close: 45_300, volume: 20_000 },
      { time: String(MINUTE_3_MS), open: 45_300, high: 45_500, low: 45_200, close: 45_450, volume: 15_000 },
    ]);
  });

  it("reads 15m bars from the continuous aggregate", async () => {
    const { response, body } = await getJson("/api/v1/bars?symbol=FPT&tf=15m");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(body.bars).toEqual([
      { time: String(BUCKET_15M_1_MS), open: 45_000, high: 45_400, low: 44_900, close: 45_300, volume: 30_000 },
      { time: String(BUCKET_15M_2_MS), open: 45_300, high: 45_500, low: 45_200, close: 45_450, volume: 15_000 },
    ]);
  });
});

describe("GET /api/v1/bars VN30F1M alias and Cache-Control", () => {
  it("resolves VN30F1M to the front-month contract", async () => {
    const { response, body } = await getJson("/api/v1/bars?symbol=VN30F1M&tf=1m");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(body).toMatchObject({ symbol: "VN30F1M", priceScale: 1, timeframe: "1m" });
    expect(body.bars).toEqual([
      { time: String(MINUTE_1_MS), open: 13_000, high: 13_050, low: 12_980, close: 13_020, volume: 500 },
    ]);
  });

  it("sets public max-age=86400 when `to` is before today and no-store when `to` includes today or is omitted", async () => {
    const past = await getJson("/api/v1/bars?symbol=FPT&tf=1D&to=2026-11-20");
    expect(past.response.headers["cache-control"]).toBe("public, max-age=86400");

    const today = await getJson("/api/v1/bars?symbol=FPT&tf=1D&to=2026-11-24");
    expect(today.response.headers["cache-control"]).toBe("no-store");

    const openEnded = await getJson("/api/v1/bars?symbol=FPT&tf=1D");
    expect(openEnded.response.headers["cache-control"]).toBe("no-store");

    const intradayPast = await getJson(
      `/api/v1/bars?symbol=FPT&tf=1m&to=${Date.parse("2026-11-23T08:00:00Z")}`,
    );
    expect(intradayPast.response.headers["cache-control"]).toBe("public, max-age=86400");
  });
});

async function createVerifiedUserCookie(name: string): Promise<{ cookie: string; userId: string }> {
  const created = await db
    .insertInto("users")
    .values({
      email: `${name}${EMAIL_DOMAIN}`,
      password_hash: "unused",
      nickname: name,
      terms_accepted_at: clock.now(),
      email_verified_at: clock.now(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const token = `${name}-session-token`;
  await db
    .insertInto("sessions")
    .values({
      user_id: created.id,
      token_hash: hashToken(token),
      last_seen_at: clock.now(),
      created_at: clock.now(),
      ip: "10.0.0.1",
    })
    .execute();
  return { cookie: `gt_session=${token}`, userId: created.id };
}

describe("GET /api/v1/quotes group=VN30", () => {
  it("returns quotes for group=VN30 and falls back to the latest ohlcv_1d close when Valkey has no hash", async () => {
    await redis.hset(
      "quote:FPTS",
      "json",
      JSON.stringify({
        v: 1,
        sym: "FPTS",
        ts: Date.parse("2026-11-24T02:59:59Z"),
        px: 31_000,
        ref: 30_000,
        ceil: 32_100,
        floor: 27_900,
        open: 30_200,
        high: 31_200,
        low: 30_100,
        chg: 1000,
        chgPct: 3.33,
        vol: 500_000,
        bid: [],
        ask: [],
        session: "CONT",
      }),
    );
    await redis.hset("sys:state", "phase:HOSE", JSON.stringify({ phase: "CONT", ts: Date.parse("2026-11-24T02:15:00Z") }));

    const { response, body } = await getJson("/api/v1/quotes?group=VN30");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.headers["cache-control"]).toBe("max-age=1");
    expect(body.session).toBe("CONT");
    expect(body.quotes.map((quote: { sym: string }) => quote.sym)).toEqual(["FPT", "FPTS"]);
    const fpt = body.quotes.find((quote: { sym: string }) => quote.sym === "FPT");
    expect(fpt).toMatchObject({ sym: "FPT", px: 45_000, ref: 45_000, vol: 0, chg: 0, chgPct: 0 });
    const fpts = body.quotes.find((quote: { sym: string }) => quote.sym === "FPTS");
    expect(fpts).toMatchObject({ sym: "FPTS", px: 31_000, vol: 500_000 });
    expect(body.priceScales).toMatchObject({ FPT: 0, FPTS: 0 });
  });
});

describe("GET /api/v1/quotes fallback bands and priceScales", () => {
  it("computes integer fallback price bands by kind (index=0%, future=7%, UPCOM=15% without float drift) and returns priceScales", async () => {
    await db
      .insertInto("instruments")
      .values({ symbol: "UP10", exchange: "UPCOM", name: "UPCOM 10k", kind: "stock", price_scale: 0 })
      .execute();
    await db
      .insertInto("ohlcv_1d")
      .values({ symbol: "UP10", date: "2026-11-23", open: 10_000, high: 10_000, low: 10_000, close: 10_000, volume: 100, source: "dnse" })
      .execute();
    await db
      .insertInto("ohlcv_1d")
      .values({ symbol: "VN30", date: "2026-11-23", open: 180_000, high: 180_000, low: 180_000, close: 180_000, volume: 100, source: "dnse" })
      .execute();
    await db
      .insertInto("ohlcv_1d")
      .values({ symbol: "41I1GC000", date: "2026-11-23", open: 10_000, high: 10_000, low: 10_000, close: 10_000, volume: 100, source: "dnse" })
      .execute();

    const { response, body } = await getJson("/api/v1/quotes?symbols=UP10,VN30,41I1GC000");
    expect(response.statusCode).toBe(HTTP.ok);
    const up10 = body.quotes.find((quote: { sym: string }) => quote.sym === "UP10");
    expect(up10).toMatchObject({ ref: 10_000, ceil: 11_500, floor: 8500 });
    const vn30 = body.quotes.find((quote: { sym: string }) => quote.sym === "VN30");
    expect(vn30).toMatchObject({ ref: 180_000, ceil: 0, floor: 0 });
    const fut = body.quotes.find((quote: { sym: string }) => quote.sym === "41I1GC000");
    expect(fut).toMatchObject({ ref: 10_000, ceil: 10_700, floor: 9300 });
    expect(body.priceScales).toMatchObject({ UP10: 0, VN30: 2, "41I1GC000": 1 });
  });
});

describe("GET /api/v1/quotes VN30F1M alias (I-7)", () => {
  it("reads the front-month contract's quote and answers it under sym VN30F1M", async () => {
    await redis.hset(
      "quote:41I1GC000",
      "json",
      JSON.stringify({
        v: 1,
        sym: "41I1GC000",
        ts: Date.parse("2026-11-24T02:59:59Z"),
        px: 13_020,
        ref: 13_000,
        ceil: 13_910,
        floor: 12_090,
        open: 13_000,
        high: 13_050,
        low: 12_980,
        chg: 20,
        chgPct: 0.15,
        vol: 500,
        bid: [],
        ask: [],
        session: "CONT",
      }),
    );

    const { response, body } = await getJson("/api/v1/quotes?symbols=VN30F1M,FPT");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(body.quotes.map((quote: { sym: string }) => quote.sym)).toEqual(["VN30F1M", "FPT"]);
    expect(body.quotes[0]).toMatchObject({ sym: "VN30F1M", px: 13_020, vol: 500 });
    expect(body.priceScales).toMatchObject({ VN30F1M: 1, FPT: 0 });
  });
});

describe("GET /api/v1/quotes group=watchlist", () => {
  it("returns 404 when requesting group=watchlist:<id> owned by another user", async () => {
    const owner = await createVerifiedUserCookie("owner");
    const other = await createVerifiedUserCookie("other");
    const list = await db
      .insertInto("watchlists")
      .values({ user_id: owner.userId, name: "Owner list", version: 1 })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("watchlist_items")
      .values({ watchlist_id: list.id, symbol: "FPT", position: 0 })
      .execute();

    const forbidden = await getJson(`/api/v1/quotes?group=watchlist:${list.id}`, { cookie: other.cookie });
    expect(forbidden.response.statusCode).toBe(HTTP.notFound);

    const guest = await getJson(`/api/v1/quotes?group=watchlist:${list.id}`);
    expect(guest.response.statusCode).toBe(HTTP.notFound);

    const allowed = await getJson(`/api/v1/quotes?group=watchlist:${list.id}`, { cookie: owner.cookie });
    expect(allowed.response.statusCode).toBe(HTTP.ok);
    expect(allowed.body.quotes.map((quote: { sym: string }) => quote.sym)).toEqual(["FPT"]);
  });
});

describe("GET /api/v1/session", () => {
  it("returns session status with phase, tradingDate, source and delayMs", async () => {
    const nowMs = clock.now().getTime();
    await redis.hset(
      "sys:state",
      "phase:HOSE",
      JSON.stringify({ phase: "ATC", ts: nowMs - SESSION_PHASE_LAG_MS }),
      "source",
      "dnse",
    );
    await redis.hset(
      "quote:FPT",
      "json",
      JSON.stringify({
        v: 1,
        sym: "FPT",
        ts: nowMs - QUOTE_DELAY_MS,
        px: 45_000,
        ref: 45_000,
        ceil: 48_150,
        floor: 41_850,
        open: 45_000,
        high: 45_000,
        low: 45_000,
        chg: 0,
        chgPct: 0,
        vol: 100,
        bid: [],
        ask: [],
        session: "ATC",
      }),
    );

    const { response, body } = await getJson("/api/v1/session");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.headers["cache-control"]).toBe("max-age=5");
    expect(body).toEqual({
      phase: "ATC",
      tradingDate: "2026-11-24",
      source: "dnse",
      delayMs: QUOTE_DELAY_MS,
    });
  });
});

describe("VN30F1M follows the app clock, not the database clock", () => {
  it("rolls to the next contract the day after the front month's last trading date", async () => {
    const afterRoll = new FakeClock(new Date("2026-12-18T03:00:00Z"));
    const rolledApp = buildApp({
      db,
      redis,
      subscriber: inertSubscriber(),
      mailer: new FakeMailer(),
      clock: afterRoll.now,
      appOrigin: APP_ORIGIN,
    });
    await rolledApp.ready();
    try {
      const response = await rolledApp.inject({ method: "GET", url: "/api/v1/instruments/VN30F1M" });
      expect(response.statusCode).toBe(HTTP.ok);
      expect(response.json()).toMatchObject({ symbol: "VN30F1M", liveSymbol: "41I1H1000", name: "VN30F2701" });
    } finally {
      await rolledApp.close();
    }
  });
});

describe("GET /api/v1/instruments/:symbol", () => {
  it("returns instrument detail including cw and future blocks and resolves VN30F1M", async () => {
    const cw = await getJson("/api/v1/instruments/cfpt2601");
    expect(cw.response.statusCode).toBe(HTTP.ok);
    expect(cw.response.headers["cache-control"]).toBe("max-age=3600");
    expect(cw.body).toEqual({
      symbol: "CFPT2601",
      exchange: "HOSE",
      name: "CW Alpha 2601",
      kind: "cw",
      priceScale: 0,
      liveSymbol: "CFPT2601",
      market: "vn",
      currency: "VND",
      cw: {
        underlying: "FPT",
        issuer: "SSI",
        exercisePrice: 48_000,
        conversionRatio: 4,
        maturityDate: "2026-12-30",
        lastTradingDate: "2026-12-28",
      },
    });

    const future = await getJson("/api/v1/instruments/VN30F1M");
    expect(future.response.statusCode).toBe(HTTP.ok);
    expect(future.response.headers["cache-control"]).toBe("max-age=60");
    expect(future.body).toEqual({
      symbol: "VN30F1M",
      exchange: "HNX",
      name: "VN30F2612",
      kind: "future",
      priceScale: 1,
      liveSymbol: "41I1GC000",
      market: "vn",
      currency: "VND",
      future: {
        underlyingIndex: "VN30",
        contractMonth: "2026-12-01",
        lastTradingDate: "2026-12-17",
        multiplier: 100_000,
      },
    });
  });
});

describe("GET /api/v1/bars on compressed chunks", () => {
  it("aggregates weeks stored in compressed chunks", async () => {
    const { rows } = await sql<{ compressed: number }>`
      SELECT count(*)::int AS compressed FROM timescaledb_information.chunks
      WHERE hypertable_name = 'ohlcv_1d' AND is_compressed
        AND range_start <= '2025-01-06' AND range_end > '2025-01-06'
    `.execute(db);
    expect(rows[0]?.compressed).toBe(1);

    const { body } = await getJson("/api/v1/bars?symbol=FPT&tf=1W&to=2025-01-31");
    expect(body.bars.at(-1)).toEqual({
      time: "2025-01-06",
      open: 100_000,
      high: 103_000,
      low: 97_500,
      close: 99_200,
      volume: 5_000_000,
    });
  });
});

describe("GET /api/v1/instruments", () => {
  const symbolsOf = (body: { instruments: Array<{ symbol: string }> }) =>
    body.instruments.map((instrument) => instrument.symbol);

  it("matches symbol prefixes case-insensitively, listed only, ascending", async () => {
    const { response, body } = await getJson("/api/v1/instruments?q=fp");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(symbolsOf(body)).toEqual(["FPT", "FPTS"]);
    expect(body.instruments[0]).toEqual({
      symbol: "FPT",
      exchange: "HOSE",
      name: "FPT Corp",
      kind: "stock",
      priceScale: 0,
    });
  });

  it("puts the exact symbol first, then name matches by symbol", async () => {
    await db
      .insertInto("instruments")
      .values({ symbol: "AFPT", exchange: "HNX", name: "Partner of FPT", kind: "stock", price_scale: 0 })
      .execute();
    const { body } = await getJson("/api/v1/instruments?q=fpt");
    expect(symbolsOf(body)).toEqual(["FPT", "AFPT", "FPTS"]);
  });

  it("rejects an empty query with 400 problem+json", async () => {
    const { response, body } = await getJson("/api/v1/instruments?q=");
    expect(response.statusCode).toBe(HTTP.badRequest);
    expect(response.headers["content-type"]).toMatch(PROBLEM_JSON);
    expect(body.code).toBe("VALIDATION_FAILED");
  });
});

describe("GET /api/v1/openapi.json", () => {
  it("documents the bars endpoint", async () => {
    const { response, body } = await getJson("/api/v1/openapi.json");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(body.paths).toHaveProperty("/api/v1/bars");
  });
});

describe("international symbol visibility (F-31, P9.1a)", () => {
  it("excludes seeded AAPL.US from VN board groups even if grouped, while search and detail find it", async () => {
    await db
      .insertInto("instruments")
      .values({
        symbol: "AAPL.US",
        exchange: "NASDAQ",
        name: "Apple Inc.",
        kind: "stock",
        price_scale: 2,
        market: "us",
        currency: "USD",
        status: "listed",
      })
      .execute();
    await db.insertInto("instrument_groups").values({ code: "VN30", symbol: "AAPL.US" }).execute();
    try {
      const vn30Board = await getJson("/api/v1/quotes?group=VN30");
      expect(vn30Board.response.statusCode).toBe(HTTP.ok);
      expect(vn30Board.body.quotes.map((q: { sym: string }) => q.sym)).not.toContain("AAPL.US");

      const hoseBoard = await getJson("/api/v1/quotes?group=HOSE");
      expect(hoseBoard.response.statusCode).toBe(HTTP.ok);
      expect(hoseBoard.body.quotes.map((q: { sym: string }) => q.sym)).not.toContain("AAPL.US");

      const search = await getJson("/api/v1/instruments?q=AAPL");
      expect(search.response.statusCode).toBe(HTTP.ok);
      expect(search.body.instruments.map((inst: { symbol: string }) => inst.symbol)).toContain("AAPL.US");

      const detail = await getJson("/api/v1/instruments/AAPL.US");
      expect(detail.response.statusCode).toBe(HTTP.ok);
      expect(detail.body).toMatchObject({
        symbol: "AAPL.US",
        exchange: "NASDAQ",
        kind: "stock",
        priceScale: 2,
        market: "us",
        currency: "USD",
        priceClass: "delayed",
      });
    } finally {
      await db.deleteFrom("instrument_groups").where("symbol", "=", "AAPL.US").execute();
      await db.deleteFrom("instruments").where("symbol", "=", "AAPL.US").execute();
    }
  });
});

const US_DELAYED_SYM = "AAPL.US";
const US_REALTIME_SYM = "NVDA.US";
const DELAYED_BAR_1_MS = Date.parse("2026-11-23T14:30:00Z");
const DELAYED_BAR_2_MS = Date.parse("2026-11-23T14:45:00Z");
const DELAYED_1H_BUCKET_MS = Date.parse("2026-11-23T14:00:00Z");
const RT_BAR_1_MS = Date.parse("2026-11-24T14:30:00Z");
const RT_BAR_2_MS = Date.parse("2026-11-24T14:31:00Z");
const US_DAILY_DATE = "2026-11-20";
const HTTP_UNPROCESSABLE = 422;

async function seedUsBarsFixtures(): Promise<void> {
  await db
    .insertInto("instruments")
    .values([
      { symbol: US_DELAYED_SYM, exchange: "NASDAQ", name: "Apple Inc.", kind: "stock", price_scale: 2, market: "us", currency: "USD" },
      { symbol: US_REALTIME_SYM, exchange: "NASDAQ", name: "NVIDIA Corp.", kind: "stock", price_scale: 2, market: "us", currency: "USD" },
    ])
    .execute();
  await db.insertInto("instrument_groups").values({ code: "US_REALTIME", symbol: US_REALTIME_SYM }).execute();
  await db
    .insertInto("ohlcv_15m_delayed")
    .values([
      { symbol: US_DELAYED_SYM, ts: new Date(DELAYED_BAR_1_MS), open: 22_500, high: 22_700, low: 22_400, close: 22_600, volume: 10_000 },
      { symbol: US_DELAYED_SYM, ts: new Date(DELAYED_BAR_2_MS), open: 22_600, high: 22_900, low: 22_550, close: 22_850, volume: 15_000 },
    ])
    .execute();
  await db
    .insertInto("ohlcv_1m")
    .values([
      { symbol: US_REALTIME_SYM, ts: new Date(RT_BAR_1_MS), open: 13_500, high: 13_550, low: 13_480, close: 13_520, volume: 5_000 },
      { symbol: US_REALTIME_SYM, ts: new Date(RT_BAR_2_MS), open: 13_520, high: 13_600, low: 13_510, close: 13_580, volume: 7_000 },
    ])
    .execute();
  await db
    .insertInto("ohlcv_1d")
    .values([
      { symbol: US_DELAYED_SYM, date: US_DAILY_DATE, open: 22_400, high: 22_800, low: 22_300, close: 22_750, volume: 500_000, source: "yahoo" },
      { symbol: US_REALTIME_SYM, date: US_DAILY_DATE, open: 13_400, high: 13_700, low: 13_300, close: 13_600, volume: 900_000, source: "alpaca" },
    ])
    .execute();
  await sql`CALL refresh_continuous_aggregate('ohlcv_15m', ${"2026-11-24T00:00:00Z"}::timestamptz, ${"2026-11-25T00:00:00Z"}::timestamptz)`.execute(db);
}

async function cleanupUsBarsFixtures(): Promise<void> {
  await db.deleteFrom("instrument_groups").where("symbol", "in", [US_DELAYED_SYM, US_REALTIME_SYM]).execute();
  await db.deleteFrom("ohlcv_15m_delayed").where("symbol", "in", [US_DELAYED_SYM, US_REALTIME_SYM]).execute();
  await db.deleteFrom("ohlcv_1m").where("symbol", "in", [US_DELAYED_SYM, US_REALTIME_SYM]).execute();
  await db.deleteFrom("ohlcv_1d").where("symbol", "in", [US_DELAYED_SYM, US_REALTIME_SYM]).execute();
  await db.deleteFrom("instruments").where("symbol", "in", [US_DELAYED_SYM, US_REALTIME_SYM]).execute();
}

describe("US delayed bars and exchange-time Cache-Control (F-31, BR-197)", () => {
  it("routes delayed US bars to ohlcv_15m_delayed/ohlcv_1d, rejects 1m/5m with 422, and uses ET Cache-Control", async () => {
    await seedUsBarsFixtures();
    try {
      const delayed1m = await getJson(`/api/v1/bars?symbol=${US_DELAYED_SYM}&tf=1m`);
      expect(delayed1m.response.statusCode).toBe(HTTP_UNPROCESSABLE);
      expect(delayed1m.body).toMatchObject({ status: HTTP_UNPROCESSABLE, code: "INSTRUMENT_MARKET_UNSUPPORTED" });

      const delayed5m = await getJson(`/api/v1/bars?symbol=${US_DELAYED_SYM}&tf=5m`);
      expect(delayed5m.response.statusCode).toBe(HTTP_UNPROCESSABLE);

      const delayed15m = await getJson(`/api/v1/bars?symbol=${US_DELAYED_SYM}&tf=15m`);
      expect(delayed15m.response.statusCode).toBe(HTTP.ok);
      expect(delayed15m.body.bars).toEqual([
        { time: String(DELAYED_BAR_1_MS), open: 22_500, high: 22_700, low: 22_400, close: 22_600, volume: 10_000 },
        { time: String(DELAYED_BAR_2_MS), open: 22_600, high: 22_900, low: 22_550, close: 22_850, volume: 15_000 },
      ]);

      const delayed1h = await getJson(`/api/v1/bars?symbol=${US_DELAYED_SYM}&tf=1h`);
      expect(delayed1h.response.statusCode).toBe(HTTP.ok);
      expect(delayed1h.body.bars).toEqual([
        { time: String(DELAYED_1H_BUCKET_MS), open: 22_500, high: 22_900, low: 22_400, close: 22_850, volume: 25_000 },
      ]);

      const delayed1d = await getJson(`/api/v1/bars?symbol=${US_DELAYED_SYM}&tf=1D`);
      expect(delayed1d.response.statusCode).toBe(HTTP.ok);
      expect(delayed1d.body.bars).toEqual([
        { time: US_DAILY_DATE, open: 22_400, high: 22_800, low: 22_300, close: 22_750, volume: 500_000 },
      ]);

      // Clock is 2026-11-24T03:00:00Z = 2026-11-23 22:00 ET (still Nov 23 in New York!).
      const nyToday = await getJson(`/api/v1/bars?symbol=${US_DELAYED_SYM}&tf=1D&to=2026-11-23`);
      expect(nyToday.response.headers["cache-control"]).toBe("no-store");
      const nyPast = await getJson(`/api/v1/bars?symbol=${US_DELAYED_SYM}&tf=1D&to=${US_DAILY_DATE}`);
      expect(nyPast.response.headers["cache-control"]).toBe("public, max-age=86400");
    } finally {
      await cleanupUsBarsFixtures();
    }
  });
});

describe("US_REALTIME detail and bars (F-31, BR-197)", () => {
  it("marks US_REALTIME as realtime and routes 1m/15m/1D to ohlcv_1m/caggs/ohlcv_1d", async () => {
    await seedUsBarsFixtures();
    try {
      const rtDetail = await getJson(`/api/v1/instruments/${US_REALTIME_SYM}`);
      expect(rtDetail.response.statusCode).toBe(HTTP.ok);
      expect(rtDetail.body).toMatchObject({ market: "us", currency: "USD", priceClass: "realtime" });

      const rt1m = await getJson(`/api/v1/bars?symbol=${US_REALTIME_SYM}&tf=1m`);
      expect(rt1m.response.statusCode).toBe(HTTP.ok);
      expect(rt1m.body.bars).toEqual([
        { time: String(RT_BAR_1_MS), open: 13_500, high: 13_550, low: 13_480, close: 13_520, volume: 5_000 },
        { time: String(RT_BAR_2_MS), open: 13_520, high: 13_600, low: 13_510, close: 13_580, volume: 7_000 },
      ]);

      const rt15m = await getJson(`/api/v1/bars?symbol=${US_REALTIME_SYM}&tf=15m`);
      expect(rt15m.response.statusCode).toBe(HTTP.ok);
      expect(rt15m.body.bars).toEqual([
        { time: String(RT_BAR_1_MS), open: 13_500, high: 13_600, low: 13_480, close: 13_580, volume: 12_000 },
      ]);

      const rt1d = await getJson(`/api/v1/bars?symbol=${US_REALTIME_SYM}&tf=1D`);
      expect(rt1d.response.statusCode).toBe(HTTP.ok);
      expect(rt1d.body.bars).toHaveLength(1);
    } finally {
      await cleanupUsBarsFixtures();
    }
  });
});
