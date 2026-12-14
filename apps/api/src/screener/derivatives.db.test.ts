import type { DerivativeScreenResult } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { runDerivativeScreen } from "./derivatives.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const DERIVATIVES_PATH = `${API_PREFIX}/screener/derivatives`;

const TODAY = "2030-06-01";
// 2030-05-31T18:00:00Z is 2030-06-01T01:00:00+07:00 in Asia/Ho_Chi_Minh (VN date = 2030-06-01).
const VN_NEXT_DAY_UTC_ISO = "2030-05-31T18:00:00.000Z";
const LIVE_PRICE_TS = new Date("2030-06-01T03:00:00.000Z");

const PREFIX = "SCRD";
// Separate prefix keeps the stale-price fixture out of the `startsWith(PREFIX)` listings below.
const STALE_PREFIX = "SCRT";
const SYM = {
  uLive: `${PREFIX}U1`,
  uEod: `${PREFIX}U2`,
  uNoPrice: `${PREFIX}U3`,
  idx1: `${PREFIX}IDX1`,
  idx2: `${PREFIX}IDX2`,
  cwItm: `${PREFIX}CW_ITM`,
  cwAtm: `${PREFIX}CW_ATM`,
  cwOtm: `${PREFIX}CW_OTM`,
  cwEod: `${PREFIX}CW_EOD`,
  cwNoPrice: `${PREFIX}CW_NOP`,
  cwToday: `${PREFIX}CW_TDY`,
  cwExpired: `${PREFIX}CW_EXP`,
  fut1: `${PREFIX}F1`,
  fut2: `${PREFIX}F2`,
  futExpired: `${PREFIX}F_EXP`,
  uStale: `${STALE_PREFIX}U`,
  cwStale: `${STALE_PREFIX}CW`,
} as const;

const ALL_SYMBOLS: readonly string[] = Object.values(SYM);

const PRICE_SCALE_STOCK = 2;
const PRICE_SCALE_CW = 0;
const PRICE_SCALE_FUTURE = 1;
const PRICE_SCALE_INDEX = 2;
const LIVE_UNDERLYING_PRICE = 25_000;
const LIVE_UNDERLYING_SCALED = 2_500_000;
const EOD_UNDERLYING_PRICE = 32_000;
const STALE_LIVE_SCALED = 4_000_000;
const STALE_LIVE_TS = new Date("2030-05-20T03:00:00.000Z");
const FRESH_EOD_PRICE = 18_000;

const HTTP = {
  ok: 200,
  badRequest: 400,
} as const;

const SEED_INSTRUMENTS = [
  { symbol: SYM.uLive, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYM.uEod, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYM.uNoPrice, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYM.idx1, exchange: "HOSE", kind: "index", price_scale: PRICE_SCALE_INDEX, status: "listed" },
  { symbol: SYM.idx2, exchange: "HNX", kind: "index", price_scale: PRICE_SCALE_INDEX, status: "listed" },
  { symbol: SYM.cwItm, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_CW, status: "listed" },
  { symbol: SYM.cwAtm, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_CW, status: "listed" },
  { symbol: SYM.cwOtm, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_CW, status: "listed" },
  { symbol: SYM.cwEod, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_CW, status: "listed" },
  { symbol: SYM.cwNoPrice, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_CW, status: "listed" },
  { symbol: SYM.cwToday, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_CW, status: "listed" },
  { symbol: SYM.cwExpired, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_CW, status: "listed" },
  { symbol: SYM.fut1, exchange: "HNX", kind: "future", price_scale: PRICE_SCALE_FUTURE, status: "listed" },
  { symbol: SYM.fut2, exchange: "HNX", kind: "future", price_scale: PRICE_SCALE_FUTURE, status: "listed" },
  { symbol: SYM.futExpired, exchange: "HNX", kind: "future", price_scale: PRICE_SCALE_FUTURE, status: "listed" },
  { symbol: SYM.uStale, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYM.cwStale, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_CW, status: "listed" },
] as const;

const SEED_CW_DETAILS = [
  {
    symbol: SYM.cwToday,
    underlying: SYM.uLive,
    issuer: "TEST",
    exercise_price: 22_000,
    conversion_ratio: "2.0000",
    maturity_date: "2030-06-05",
    last_trading_date: TODAY,
  },
  {
    symbol: SYM.cwItm,
    underlying: SYM.uLive,
    issuer: "TEST",
    exercise_price: 20_000,
    conversion_ratio: "2.0000",
    maturity_date: "2030-07-15",
    last_trading_date: "2030-07-10",
  },
  {
    symbol: SYM.cwEod,
    underlying: SYM.uEod,
    issuer: "TEST",
    exercise_price: 30_000,
    conversion_ratio: "2.5000",
    maturity_date: "2030-07-20",
    last_trading_date: "2030-07-18",
  },
  {
    symbol: SYM.cwAtm,
    underlying: SYM.uLive,
    issuer: "TEST",
    exercise_price: LIVE_UNDERLYING_PRICE,
    conversion_ratio: "1.5000",
    maturity_date: "2030-08-15",
    last_trading_date: "2030-08-10",
  },
  {
    symbol: SYM.cwNoPrice,
    underlying: SYM.uNoPrice,
    issuer: "TEST",
    exercise_price: 15_000,
    conversion_ratio: "1.0000",
    maturity_date: "2030-08-20",
    last_trading_date: "2030-08-18",
  },
  {
    symbol: SYM.cwOtm,
    underlying: SYM.uLive,
    issuer: "TEST",
    exercise_price: 30_000,
    conversion_ratio: "4.0000",
    maturity_date: "2030-09-15",
    last_trading_date: "2030-09-10",
  },
  {
    symbol: SYM.cwStale,
    underlying: SYM.uStale,
    issuer: "TEST",
    exercise_price: 20_000,
    conversion_ratio: "2.0000",
    maturity_date: "2030-07-25",
    last_trading_date: "2030-07-22",
  },
  {
    symbol: SYM.cwExpired,
    underlying: SYM.uLive,
    issuer: "TEST",
    exercise_price: 20_000,
    conversion_ratio: "2.0000",
    maturity_date: "2030-06-04",
    last_trading_date: "2030-05-31",
  },
] as const;

const SEED_FUTURE_DETAILS = [
  {
    symbol: SYM.fut1,
    underlying_index: SYM.idx1,
    contract_month: "2030-07-01",
    last_trading_date: "2030-07-18",
    multiplier: 100_000,
  },
  {
    symbol: SYM.fut2,
    underlying_index: SYM.idx2,
    contract_month: "2030-08-01",
    last_trading_date: "2030-08-15",
    multiplier: 100_000,
  },
  {
    symbol: SYM.futExpired,
    underlying_index: SYM.idx1,
    contract_month: "2030-05-01",
    last_trading_date: "2030-05-31",
    multiplier: 100_000,
  },
] as const;

const SEED_OHLCV_1D = [
  {
    symbol: SYM.uStale,
    date: "2030-05-30",
    open: 1_800_000,
    high: 1_800_000,
    low: 1_800_000,
    close: 1_800_000,
    volume: 1000,
    source: "test",
  },
  {
    symbol: SYM.uLive,
    date: "2030-05-31",
    open: 1_000_000,
    high: 1_000_000,
    low: 1_000_000,
    close: 1_000_000,
    volume: 1000,
    source: "test",
  },
  {
    symbol: SYM.uEod,
    date: "2030-05-20",
    open: 1_500_000,
    high: 1_500_000,
    low: 1_500_000,
    close: 1_500_000,
    volume: 1000,
    source: "test",
  },
  {
    symbol: SYM.uEod,
    date: "2030-05-31",
    open: 3_200_000,
    high: 3_200_000,
    low: 3_200_000,
    close: 3_200_000,
    volume: 1000,
    source: "test",
  },
] as const;

async function cleanupTestData(db: Kysely<DB>): Promise<void> {
  await db.deleteFrom("cw_details").where("symbol", "in", ALL_SYMBOLS).execute();
  await db.deleteFrom("future_details").where("symbol", "in", ALL_SYMBOLS).execute();
  await db.deleteFrom("latest_prices").where("symbol", "in", ALL_SYMBOLS).execute();
  await db.deleteFrom("ohlcv_1d").where("symbol", "in", ALL_SYMBOLS).execute();
  await db.deleteFrom("instruments").where("symbol", "in", ALL_SYMBOLS).execute();
}

async function seedTestData(db: Kysely<DB>): Promise<void> {
  await cleanupTestData(db);
  await db.insertInto("instruments").values([...SEED_INSTRUMENTS]).execute();
  await db.insertInto("cw_details").values([...SEED_CW_DETAILS]).execute();
  await db.insertInto("future_details").values([...SEED_FUTURE_DETAILS]).execute();
  // uLive has latest_prices = 2_500_000 (price_scale=2 => 25_000) and older ohlcv_1d = 1_000_000 (10_000).
  await db
    .insertInto("latest_prices")
    .values([
      { symbol: SYM.uLive, ts: LIVE_PRICE_TS, close: LIVE_UNDERLYING_SCALED },
      // Realtime stopped on 2030-05-20; the 2030-05-30 daily bar is newer and must win.
      { symbol: SYM.uStale, ts: STALE_LIVE_TS, close: STALE_LIVE_SCALED },
    ])
    .execute();
  await db.insertInto("ohlcv_1d").values([...SEED_OHLCV_1D]).execute();
}

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL, { db: TEST_VALKEY_DB });
let app: FastifyInstance;

beforeAll(async () => {
  await seedTestData(db);
  const clock = new FakeClock(new Date(VN_NEXT_DAY_UTC_ISO));
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => clock.now(),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await cleanupTestData(db);
  await redis.quit();
  await closeDb(db);
});

describe("runDerivativeScreen CW queries (BR-80)", () => {
  it("classifies CW itm/atm/otm by underlying price (latest_prices and ohlcv_1d fallback) and sorts by maturity_date ASC, symbol ASC", async () => {
    const result = await runDerivativeScreen(db, { kind: "cw" }, TODAY);
    const ownRows = result.rows.filter((row) => row.symbol.startsWith(PREFIX));

    expect(ownRows.map((row) => row.symbol)).toEqual([
      SYM.cwToday,
      SYM.cwItm,
      SYM.cwEod,
      SYM.cwAtm,
      SYM.cwNoPrice,
      SYM.cwOtm,
    ]);

    const bySymbol = new Map(ownRows.map((row) => [row.symbol, row]));
    expect(bySymbol.get(SYM.cwItm)).toEqual({
      symbol: SYM.cwItm,
      underlying: SYM.uLive,
      maturityDate: "2030-07-15",
      exercisePrice: 20_000,
      conversionRatio: 2,
      underlyingPrice: LIVE_UNDERLYING_PRICE,
      moneyness: "itm",
    });
    expect(bySymbol.get(SYM.cwAtm)?.moneyness).toBe("atm");
    expect(bySymbol.get(SYM.cwAtm)?.underlyingPrice).toBe(LIVE_UNDERLYING_PRICE);
    expect(bySymbol.get(SYM.cwOtm)?.moneyness).toBe("otm");
    expect(bySymbol.get(SYM.cwOtm)?.underlyingPrice).toBe(LIVE_UNDERLYING_PRICE);
    expect(bySymbol.get(SYM.cwEod)).toEqual({
      symbol: SYM.cwEod,
      underlying: SYM.uEod,
      maturityDate: "2030-07-20",
      exercisePrice: 30_000,
      conversionRatio: 2.5,
      underlyingPrice: EOD_UNDERLYING_PRICE,
      moneyness: "itm",
    });
  });

  it("excludes expired CW where last_trading_date < today and keeps last_trading_date = today", async () => {
    const result = await runDerivativeScreen(db, { kind: "cw", underlying: SYM.uLive }, TODAY);
    const symbols = result.rows.map((row) => row.symbol);

    expect(symbols).not.toContain(SYM.cwExpired);
    expect(symbols).toContain(SYM.cwToday);
  });
});

describe("runDerivativeScreen CW underlying price freshness (BR-80, BR-81)", () => {
  it("ignores a latest_prices row older than the newest daily bar of the underlying", async () => {
    const result = await runDerivativeScreen(db, { kind: "cw", underlying: SYM.uStale }, TODAY);

    expect(result.rows).toEqual([
      {
        symbol: SYM.cwStale,
        underlying: SYM.uStale,
        maturityDate: "2030-07-25",
        exercisePrice: 20_000,
        conversionRatio: 2,
        underlyingPrice: FRESH_EOD_PRICE,
        moneyness: "otm",
      },
    ]);
  });
});

describe("runDerivativeScreen CW filters (BR-80)", () => {
  it("filters CW maturity range inclusively on both maturityFrom and maturityTo", async () => {
    const result = await runDerivativeScreen(
      db,
      {
        kind: "cw",
        underlying: SYM.uLive,
        maturityFrom: "2030-07-15",
        maturityTo: "2030-08-15",
      },
      TODAY,
    );

    expect(result.rows.map((row) => row.symbol)).toEqual([SYM.cwItm, SYM.cwAtm]);
  });

  it("filters CW by underlying symbol", async () => {
    const result = await runDerivativeScreen(db, { kind: "cw", underlying: SYM.uEod }, TODAY);

    expect(result.rows.map((row) => row.symbol)).toEqual([SYM.cwEod]);
  });
});

describe("runDerivativeScreen moneyness & futures (BR-80)", () => {
  it("returns CW without underlying price with moneyness null when no moneyness filter is set", async () => {
    const result = await runDerivativeScreen(db, { kind: "cw", underlying: SYM.uNoPrice }, TODAY);

    expect(result.rows).toEqual([
      {
        symbol: SYM.cwNoPrice,
        underlying: SYM.uNoPrice,
        maturityDate: "2030-08-20",
        exercisePrice: 15_000,
        conversionRatio: 1,
        underlyingPrice: null,
        moneyness: null,
      },
    ]);
  });

  it("excludes null, atm, and otm rows when filtering moneyness=itm", async () => {
    const result = await runDerivativeScreen(db, { kind: "cw", moneyness: "itm" }, TODAY);
    const ownRows = result.rows.filter((row) => row.symbol.startsWith(PREFIX));

    expect(ownRows.map((row) => row.symbol)).toEqual([SYM.cwToday, SYM.cwItm, SYM.cwEod]);
    expect(ownRows.every((row) => row.moneyness === "itm")).toBe(true);
  });

  it("filters active futures by underlying index with null CW fields and maturityDate = last_trading_date", async () => {
    const result = await runDerivativeScreen(db, { kind: "future", underlying: SYM.idx1 }, TODAY);

    expect(result.rows).toEqual([
      {
        symbol: SYM.fut1,
        underlying: SYM.idx1,
        maturityDate: "2030-07-18",
        exercisePrice: null,
        conversionRatio: null,
        underlyingPrice: null,
        moneyness: null,
      },
    ]);
  });
});

describe("runDerivativeScreen futures maturity filter (BR-80)", () => {
  it("filters futures by last_trading_date range inclusively", async () => {
    const result = await runDerivativeScreen(
      db,
      { kind: "future", maturityFrom: "2030-08-01", maturityTo: "2030-08-31" },
      TODAY,
    );
    const ownRows = result.rows.filter((row) => row.symbol.startsWith(PREFIX));

    expect(ownRows.map((row) => row.symbol)).toEqual([SYM.fut2]);
  });
});

describe("US underlying isolation in derivative screens", () => {
  const underlying = "AAPL.US";
  const cw = "S15CW";
  const future = "S15FUT";
  const unprocessable = 422;

  beforeAll(async () => {
    await db.insertInto("instruments").values([
      { symbol: underlying, exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD" },
      { symbol: cw, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_CW },
      { symbol: future, exchange: "HNX", kind: "future", price_scale: PRICE_SCALE_FUTURE },
    ]).execute();
    await db.insertInto("cw_details").values({ ...SEED_CW_DETAILS[0], symbol: cw, underlying }).execute();
    await db.insertInto("future_details")
      .values({ ...SEED_FUTURE_DETAILS[0], symbol: future, underlying_index: underlying })
      .execute();
  });

  afterAll(async () => {
    await db.deleteFrom("cw_details").where("symbol", "=", cw).execute();
    await db.deleteFrom("future_details").where("symbol", "=", future).execute();
    await db.deleteFrom("instruments").where("symbol", "in", [underlying, cw, future]).execute();
  });

  it.each(["cw", "future"] as const)("rejects an explicit US underlying for %s", async (kind) => {
    const response = await app.inject({
      method: "POST",
      url: DERIVATIVES_PATH,
      headers: { origin: APP_ORIGIN },
      payload: { kind, underlying },
    });
    expect(response.statusCode).toBe(unprocessable);
    expect(response.json()).toMatchObject({ code: "INSTRUMENT_MARKET_UNSUPPORTED" });
  });

  it.each(["cw", "future"] as const)("omits %s rows linked to a US underlying without an explicit filter", async (kind) => {
    const { rows } = await runDerivativeScreen(db, { kind }, TODAY);
    const symbols = rows.map((row) => row.symbol);
    expect(symbols).not.toContain(kind === "cw" ? cw : future);
    expect(symbols).toContain(kind === "cw" ? SYM.cwToday : SYM.fut1);
  });
});

describe("POST /api/v1/screener/derivatives", () => {
  it("exposes public endpoint using VN date from clock() and validates body", async () => {
    const cwResponse = await app.inject({
      method: "POST",
      url: DERIVATIVES_PATH,
      headers: { origin: APP_ORIGIN },
      payload: { kind: "cw", underlying: SYM.uLive },
    });

    expect(cwResponse.statusCode).toBe(HTTP.ok);
    const cwBody = cwResponse.json<DerivativeScreenResult>();
    // Clock is 2030-05-31T18:00:00Z = 2030-06-01 01:00 VN, so cwExpired (2030-05-31) must be excluded.
    expect(cwBody.rows.map((row) => row.symbol)).toEqual([
      SYM.cwToday,
      SYM.cwItm,
      SYM.cwAtm,
      SYM.cwOtm,
    ]);

    const futureResponse = await app.inject({
      method: "POST",
      url: DERIVATIVES_PATH,
      headers: { origin: APP_ORIGIN },
      payload: { kind: "future", underlying: SYM.idx1 },
    });

    expect(futureResponse.statusCode).toBe(HTTP.ok);
    const futureBody = futureResponse.json<DerivativeScreenResult>();
    expect(futureBody.rows.map((row) => row.symbol)).toEqual([SYM.fut1]);

    const badResponse = await app.inject({
      method: "POST",
      url: DERIVATIVES_PATH,
      headers: { origin: APP_ORIGIN },
      payload: { kind: "option" },
    });
    expect(badResponse.statusCode).toBe(HTTP.badRequest);
  });
});
