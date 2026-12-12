import type { Quote } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createTestInstrument, deleteTestInstruments } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const PREFIX = "WMKT";
const SPIKE = `${PREFIX}A`;
const CALM = `${PREFIX}B`;
const NO_PROFILE = `${PREFIX}C`;
const MARK_10_00 = 60;
const AVERAGE = 1_000;
const NOW = new Date("2030-03-08T10:02:00+07:00");
const ISSUE_SHARES = 1_500_000_000;
const HTTP_OK = 200;
const DAY_MS = 86_400_000;
const SPIKE_VOLUME = 2_500;
const CALM_VOLUME = 1_500;
const UNPROFILED_VOLUME = 99_000;
const SPIKE_RATIO = SPIKE_VOLUME / AVERAGE;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;

function quote(sym: string, vol: number, ts = NOW.getTime()): Quote {
  return { v: 1, sym, ts, px: 10_000, ref: 10_000, ceil: 10_700, floor: 9_300, open: 10_000, high: 10_000, low: 10_000, chg: 0, chgPct: 0, vol, bid: [], ask: [], session: "CONT" };
}

async function get(url: string) {
  return app.inject({ method: "GET", url: `${API_PREFIX}${url}` });
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestInstruments(db, PREFIX);
  for (const symbol of [SPIKE, CALM, NO_PROFILE]) await createTestInstrument(db, { symbol, exchange: "HOSE", kind: "stock" });
  await db.deleteFrom("company_profiles").where("symbol", "like", `${PREFIX}%`).execute();
  await db.insertInto("company_profiles").values({ symbol: SPIKE, company_type: "normal", industry: "Công nghệ", issue_shares: ISSUE_SHARES, source: "test" }).execute();
  await db.deleteFrom("volume_profiles").where("symbol", "like", `${PREFIX}%`).execute();
  await db
    .insertInto("volume_profiles")
    .values([SPIKE, CALM].map((symbol) => ({ symbol, minute_of_session: MARK_10_00, avg_cum_volume: AVERAGE, sessions: 20, computed_for: "2030-03-07" })))
    .execute();
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => new FakeClock(NOW).now(), marketClock: () => NOW, appOrigin: "http://app.test" });
  await app.ready();
});

beforeEach(async () => {
  await redis.flushdb();
});

afterAll(async () => {
  await app.close();
  await db.deleteFrom("volume_profiles").where("symbol", "like", `${PREFIX}%`).execute();
  await db.deleteFrom("company_profiles").where("symbol", "like", `${PREFIX}%`).execute();
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("GET /market/meta (R7)", () => {
  it("returns industry and issue shares, null without a company profile", async () => {
    const res = await get("/market/meta?group=HOSE");
    expect(res.statusCode).toBe(HTTP_OK);
    const mine = res.json<{ symbols: { symbol: string }[] }>().symbols.filter((row) => row.symbol.startsWith(PREFIX));
    expect(mine).toEqual([
      { symbol: SPIKE, industry: "Công nghệ", issueShares: ISSUE_SHARES },
      { symbol: CALM, industry: null, issueShares: null },
      { symbol: NO_PROFILE, industry: null, issueShares: null },
    ]);
  });
});

describe("GET /market/volume-spikes (R8, RF8)", () => {
  it("lists a symbol at 2,5× its average at the same mark and skips 1,5×", async () => {
    await redis.hset(`quote:${SPIKE}`, "json", JSON.stringify(quote(SPIKE, SPIKE_VOLUME)));
    await redis.hset(`quote:${CALM}`, "json", JSON.stringify(quote(CALM, CALM_VOLUME)));
    await redis.hset(`quote:${NO_PROFILE}`, "json", JSON.stringify(quote(NO_PROFILE, UNPROFILED_VOLUME)));

    const res = await get("/market/volume-spikes?group=HOSE");
    expect(res.statusCode).toBe(HTTP_OK);
    expect(res.json()).toEqual({
      asOfMark: MARK_10_00,
      spikes: [{ symbol: SPIKE, ratio: SPIKE_RATIO, volume: SPIKE_VOLUME, averageVolume: AVERAGE }],
    });
  });

  it("ignores quotes from an earlier session (weekend or holiday: full-day volume vs a morning mark)", async () => {
    const yesterday = NOW.getTime() - DAY_MS;
    await redis.hset(`quote:${SPIKE}`, "json", JSON.stringify(quote(SPIKE, SPIKE_VOLUME, yesterday)));

    const res = await get("/market/volume-spikes?group=HOSE&k=1.5");
    expect(res.json()).toEqual({ asOfMark: MARK_10_00, spikes: [] });
  });

  it("excludes non-VN instruments from meta and volume spikes even if assigned to VN30", async () => {
    try {
      await db
        .insertInto("instruments")
        .values({ symbol: "AAPL.US", exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" })
        .onConflict((oc) => oc.column("symbol").doNothing())
        .execute();
      await db
        .insertInto("instrument_groups")
        .values({ code: "VN30", symbol: "AAPL.US" })
        .onConflict((oc) => oc.doNothing())
        .execute();
      await db
        .insertInto("volume_profiles")
        .values({ symbol: "AAPL.US", minute_of_session: MARK_10_00, avg_cum_volume: AVERAGE, sessions: 20, computed_for: "2030-03-07" })
        .onConflict((oc) => oc.doNothing())
        .execute();
      await redis.hset("quote:AAPL.US", "json", JSON.stringify(quote("AAPL.US", SPIKE_VOLUME + SPIKE_VOLUME)));

      const meta = await get("/market/meta?group=VN30");
      expect(meta.statusCode).toBe(HTTP_OK);
      expect(meta.json<{ symbols: { symbol: string }[] }>().symbols.map((row) => row.symbol)).not.toContain("AAPL.US");

      const spikes = await get("/market/volume-spikes?group=VN30");
      expect(spikes.statusCode).toBe(HTTP_OK);
      expect(spikes.json<{ spikes: { symbol: string }[] }>().spikes.map((row) => row.symbol)).not.toContain("AAPL.US");
    } finally {
      await redis.del("quote:AAPL.US");
      await db.deleteFrom("volume_profiles").where("symbol", "=", "AAPL.US").execute();
      await db.deleteFrom("instrument_groups").where("symbol", "=", "AAPL.US").execute();
      await db.deleteFrom("instruments").where("symbol", "=", "AAPL.US").execute();
    }
  });
});
