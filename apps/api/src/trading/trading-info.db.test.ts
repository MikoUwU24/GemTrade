import { closeDb, createDb } from "@gemtrade/db";
import { createTestFutureContract, createTestInstrument, deleteTestInstruments } from "@gemtrade/trading-store";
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
const PREFIX = "S6TI";
const STOCK_SYM = `${PREFIX}S`;
const FUT_SYM = `${PREFIX}F`;
const TRADE_DATE = "2031-01-10";
const NOW_MS = Date.parse("2031-01-10T03:05:30.000Z");
const US_OPEN_MS = Date.parse("2031-01-10T15:05:30.000Z");
const US_SYM = `${PREFIX}AAPL.US`;
const US_REF_PRICE = 20_000;
const US_PRICE_SCALE = 2;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clockNowMs = NOW_MS;

beforeAll(async () => {
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => new Date(clockNowMs),
    marketClock: () => new Date(clockNowMs),
    appOrigin: "http://app.test",
  });
  await app.ready();
  await db.deleteFrom("latest_prices").where("symbol", "=", US_SYM).execute();
  await db.deleteFrom("trading_calendar").where("market", "=", "us").where("date", "=", TRADE_DATE).execute();
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await createTestFutureContract(db, { symbol: FUT_SYM, lastTradingDate: "2031-01-16" });
  await db
    .insertInto("instruments")
    .values({ symbol: US_SYM, exchange: "NASDAQ", kind: "stock", price_scale: US_PRICE_SCALE, market: "us", currency: "USD" })
    .execute();
  await db
    .insertInto("latest_prices")
    .values({ symbol: US_SYM, close: US_REF_PRICE, ts: new Date(US_OPEN_MS) })
    .execute();
  await db
    .insertInto("trading_calendar")
    .values({
      market: "us",
      date: TRADE_DATE,
      is_trading_day: true,
      opens_at: new Date("2031-01-10T14:30:00.000Z"),
      closes_at: new Date("2031-01-10T21:00:00.000Z"),
      source: PREFIX,
    })
    .execute();
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: STOCK_SYM, trading_date: TRADE_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "dnse" },
      { symbol: FUT_SYM, trading_date: TRADE_DATE, ref: 13_000, ceil: 13_910, floor: 12_090, source: "dnse" },
    ])
    .execute();
});

beforeEach(async () => {
  clockNowMs = NOW_MS;
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  await redis.hset(
    "sys:state",
    "phase:HOSE",
    JSON.stringify({ phase: "CONT", ts: NOW_MS }),
    "phase:DERIVATIVES",
    JSON.stringify({ phase: "ATO", ts: NOW_MS }),
  );
});

afterAll(async () => {
  await db.deleteFrom("latest_prices").where("symbol", "=", US_SYM).execute();
  await db.deleteFrom("trading_calendar").where("market", "=", "us").where("date", "=", TRADE_DATE).execute();
  await deleteTestInstruments(db, PREFIX);
  await app.close();
  await redis.quit();
  await closeDb(db);
});

describe("GET /instruments/:symbol/trading-info", () => {
  it("returns US rules, priceScale 2, null limits, latest_prices refPrice, and US calendar phase", async () => {
    clockNowMs = US_OPEN_MS;
    const response = await app.inject({ method: "GET", url: `${API_PREFIX}/instruments/${US_SYM}/trading-info` });
    expect(response.statusCode).toBe(HTTP_OK);
    expect(response.json()).toMatchObject({
      symbol: US_SYM,
      contractSymbol: US_SYM,
      kind: "stock",
      exchange: "NASDAQ",
      priceScale: US_PRICE_SCALE,
      tradingDate: TRADE_DATE,
      phase: "CONT",
      tradable: true,
      lotSize: 1,
      tickSizes: [{ minPrice: 100, tick: 1 }],
      limits: null,
      fees: { tradeFeeBps: 0, sellTaxBps: 0 },
      futures: null,
      us: { minTradablePrice: 100, mktHoldBps: 500, secFeeSellPerMillion: 0, refPrice: US_REF_PRICE },
    });
  });
});

describe("GET /instruments/:symbol/trading-info — VN", () => {
  it("stock: lot 100, HOSE ticks, limits, fees 15/10, futures null", async () => {
    const response = await app.inject({ method: "GET", url: `${API_PREFIX}/instruments/${STOCK_SYM}/trading-info` });
    expect(response.statusCode).toBe(HTTP_OK);
    expect(response.json()).toMatchObject({
      symbol: STOCK_SYM,
      contractSymbol: STOCK_SYM,
      kind: "stock",
      lotSize: 100,
      phase: "CONT",
      tradable: true,
      limits: { ref: 45_000, ceil: 48_150, floor: 41_850 },
      fees: { tradeFeeBps: 15, sellTaxBps: 10 },
      futures: null,
    });
  });

  it("futures contract: lot 1, tick 1, vndPerPriceUnit 10,000, margin 1,700 bps, phase from DERIVATIVES", async () => {
    const response = await app.inject({ method: "GET", url: `${API_PREFIX}/instruments/${FUT_SYM}/trading-info` });
    expect(response.statusCode).toBe(HTTP_OK);
    expect(response.json()).toMatchObject({
      symbol: FUT_SYM,
      contractSymbol: FUT_SYM,
      kind: "future",
      lotSize: 1,
      phase: "ATO",
      fees: null,
      futures: { vndPerPriceUnit: 10_000, initialMarginBps: 1700, feePerContract: 20_000, taxBps: 5 },
    });
  });
});

describe("GET /instruments/:symbol/trading-info — errors", () => {
  it("unknown symbol -> 404 INSTRUMENT_NOT_FOUND", async () => {
    const response = await app.inject({ method: "GET", url: `${API_PREFIX}/instruments/NOPE_S6/trading-info` });
    expect(response.statusCode).toBe(HTTP_NOT_FOUND);
    expect(response.json()).toMatchObject({ code: "INSTRUMENT_NOT_FOUND" });
  });
});
