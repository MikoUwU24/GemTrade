import { closeDb, createDb } from "@gemtrade/db";
import { createTestFutureContract, createTestInstrument, deleteTestInstruments } from "@gemtrade/trading-store";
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
const PREFIX = "S6TI";
const STOCK_SYM = `${PREFIX}S`;
const FUT_SYM = `${PREFIX}F`;
const TRADE_DATE = "2031-01-10";
const NOW_MS = Date.parse("2031-01-10T03:05:30.000Z");
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;

beforeAll(async () => {
  const clock = new FakeClock(new Date(NOW_MS));
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => clock.now(),
    marketClock: () => clock.now(),
    appOrigin: "http://app.test",
  });
  await app.ready();
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await createTestFutureContract(db, { symbol: FUT_SYM, lastTradingDate: "2031-01-16" });
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: STOCK_SYM, trading_date: TRADE_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "dnse" },
      { symbol: FUT_SYM, trading_date: TRADE_DATE, ref: 13_000, ceil: 13_910, floor: 12_090, source: "dnse" },
    ])
    .execute();
});

beforeEach(async () => {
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
  await deleteTestInstruments(db, PREFIX);
  await app.close();
  await redis.quit();
  await closeDb(db);
});

describe("GET /instruments/:symbol/trading-info", () => {
  it("rejects a US stock before applying VN fees and price bands", async () => {
    const symbol = `${PREFIX}AAPL.US`;
    const unprocessable = 422;
    await db.insertInto("instruments")
      .values({ symbol, exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD" })
      .execute();
    const response = await app.inject({ method: "GET", url: `${API_PREFIX}/instruments/${symbol}/trading-info` });
    expect(response.statusCode).toBe(unprocessable);
    expect(response.json()).toMatchObject({ code: "INSTRUMENT_MARKET_UNSUPPORTED" });
  });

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

  it("unknown symbol -> 404 INSTRUMENT_NOT_FOUND", async () => {
    const response = await app.inject({ method: "GET", url: `${API_PREFIX}/instruments/NOPE_S6/trading-info` });
    expect(response.statusCode).toBe(HTTP_NOT_FOUND);
    expect(response.json()).toMatchObject({ code: "INSTRUMENT_NOT_FOUND" });
  });
});
