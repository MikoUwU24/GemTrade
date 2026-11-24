import { closeDb, createDb } from "@gemtrade/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { guestOnlyAppDeps } from "../auth/test-support.js";
import { buildApp } from "../app.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const FIXTURE_SYMBOLS = ["FPT", "FPTS", "VNINDEX", "NEWCO", "AFPT", "FPTOLD"];
const HTTP = { ok: 200, badRequest: 400, notFound: 404 } as const;
const PROBLEM_JSON = /^application\/problem\+json/;

const INSTRUMENTS = [
  { symbol: "FPT", exchange: "HOSE", name: "FPT Corp", kind: "stock", price_scale: 0 },
  { symbol: "FPTS", exchange: "HOSE", name: "FPT Securities", kind: "stock", price_scale: 0 },
  { symbol: "VNINDEX", exchange: "INDEX", name: "VN-Index", kind: "index", price_scale: 2 },
  { symbol: "NEWCO", exchange: "HOSE", name: null, kind: "stock", price_scale: 0 },
  {
    symbol: "FPTOLD",
    exchange: "HOSE",
    name: "Old FPT line",
    kind: "stock",
    price_scale: 0,
    status: "delisted",
  },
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

const db = createDb(TEST_DATABASE_URL);
const app = buildApp(guestOnlyAppDeps(db));

async function deleteFixtures(): Promise<void> {
  for (const table of ["indicators_daily", "ohlcv_1d_raw", "adjustment_events", "ohlcv_1d"] as const) {
    await db.deleteFrom(table).where("symbol", "in", FIXTURE_SYMBOLS).execute();
  }
  await db.deleteFrom("instruments").where("symbol", "in", FIXTURE_SYMBOLS).execute();
}

async function seedFixtures(): Promise<void> {
  await db.insertInto("instruments").values(INSTRUMENTS).execute();
  await db
    .insertInto("ohlcv_1d")
    .values(
      FPT_BARS.map((bar) => ({ ...bar, symbol: "FPT", source: "api-db-test" })),
    )
    .execute();
  await sql`
    SELECT compress_chunk(c, if_not_compressed => true)
    FROM show_chunks('ohlcv_1d', older_than => INTERVAL '180 days') c
  `.execute(db);
}

async function getJson(url: string) {
  const response = await app.inject({ method: "GET", url });
  return { response, body: response.json() };
}

beforeAll(async () => {
  await deleteFixtures();
  await seedFixtures();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await deleteFixtures();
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
    "tf=5m",
    "limit=0",
    "limit=99999",
    "to=2026-13-01",
  ])("answers 400 VALIDATION_FAILED for %s", async (badParameter) => {
    const { response, body } = await getJson(`/api/v1/bars?symbol=FPT&${badParameter}`);
    expect(response.statusCode).toBe(HTTP.badRequest);
    expect(response.headers["content-type"]).toMatch(PROBLEM_JSON);
    expect(body).toMatchObject({ status: HTTP.badRequest, code: "VALIDATION_FAILED" });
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
