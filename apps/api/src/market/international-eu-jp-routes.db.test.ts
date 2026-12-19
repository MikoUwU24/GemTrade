import { closeDb, createDb } from "@gemtrade/db";
import { createVerifiedTestUser, deleteTestUsers, openInternationalAccount } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import { buildApp } from "../app.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const EMAIL_DOMAIN = "market-eu-jp.example";
const PREFIX = "MEJ";
const XETRA_SYM = `${PREFIX}SAP.DE`;
const LSE_SYM = `${PREFIX}VOD.L`;
const TSE_SYM = `${PREFIX}TOY.T`;
const SYMBOLS = [XETRA_SYM, LSE_SYM, TSE_SYM];
const CENT_PRICE_SCALE = 2;
const TEST_GROUP = "XETRA_UNIVERSE";
const HTTP = { ok: 200, unprocessable: 422 } as const;
const BAR_1_MS = Date.parse("2031-03-03T09:00:00Z");
const BAR_2_MS = Date.parse("2031-03-03T09:15:00Z");
const BUCKET_1H_MS = Date.parse("2031-03-03T09:00:00Z");
const DAILY_DATE = "2031-02-28";
const FRESH_AS_OF = "2031-03-03T09:30:00Z";
const INITIAL_USD = 1_000_000;
const CALENDAR_SOURCE = "test-mej-s16";
// 10:00 UTC on 2031-03-03 is 11:00 in Frankfurt (open) and 19:00 in Tokyo (closed).
const CALENDARS = [
  { market: "xetra", date: "2031-03-03", opens_at: new Date("2031-03-03T08:00:00Z"), closes_at: new Date("2031-03-03T16:30:00Z") },
  { market: "tse", date: "2031-03-03", opens_at: new Date("2031-03-03T00:00:00Z"), closes_at: new Date("2031-03-03T06:30:00Z") },
] as const;
const SESSION_TOKEN = "mej-session-token";

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const clock = new FakeClock(new Date("2031-03-03T10:00:00Z"));
let app: FastifyInstance;

async function getJson(url: string, headers?: Record<string, string>) {
  const response = await app.inject({ method: "GET", url, ...(headers ? { headers } : {}) });
  return { response, body: response.json() };
}

async function cleanup(): Promise<void> {
  await deleteTestUsers(db, EMAIL_DOMAIN);
  await db.deleteFrom("trading_calendar").where("source", "=", CALENDAR_SOURCE).execute();
  await db.deleteFrom("instrument_groups").where("symbol", "in", SYMBOLS).execute();
  await db.deleteFrom("ohlcv_15m_delayed").where("symbol", "in", SYMBOLS).execute();
  await db.deleteFrom("ohlcv_1d").where("symbol", "in", SYMBOLS).execute();
  await db.deleteFrom("instruments").where("symbol", "in", SYMBOLS).execute();
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${String(TEST_VALKEY_DB)}; refusing to touch another db`);
  }
  await cleanup();
  const stock = { kind: "stock", status: "listed" } as const;
  await db
    .insertInto("instruments")
    .values([
      { ...stock, symbol: XETRA_SYM, exchange: "XETRA", name: "MEJ SAP", price_scale: 2, market: "xetra", currency: "EUR" },
      { ...stock, symbol: LSE_SYM, exchange: "LSE", name: "MEJ Vodafone", price_scale: 2, market: "lse", currency: "GBP" },
      { ...stock, symbol: TSE_SYM, exchange: "TSE", name: "MEJ Toyota", price_scale: 1, market: "tse", currency: "JPY" },
    ])
    .execute();
  await db.insertInto("instrument_groups").values({ code: TEST_GROUP, symbol: XETRA_SYM }).execute();
  for (const row of CALENDARS) {
    const values = { is_trading_day: true, opens_at: row.opens_at, closes_at: row.closes_at, source: CALENDAR_SOURCE };
    await db
      .insertInto("trading_calendar")
      .values({ market: row.market, date: row.date, ...values })
      .onConflict((oc) => oc.columns(["market", "date"]).doUpdateSet(values))
      .execute();
  }
  await db
    .insertInto("ohlcv_15m_delayed")
    .values([
      { symbol: XETRA_SYM, ts: new Date(BAR_1_MS), open: 23_000, high: 23_200, low: 22_900, close: 23_100, volume: 1_000 },
      { symbol: XETRA_SYM, ts: new Date(BAR_2_MS), open: 23_100, high: 23_400, low: 23_050, close: 23_350, volume: 2_000 },
    ])
    .execute();
  await db
    .insertInto("ohlcv_1d")
    .values({ symbol: TSE_SYM, date: DAILY_DATE, open: 28_000, high: 28_500, low: 27_900, close: 28_340, volume: 9_000, source: "yahoo" })
    .execute();
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: clock.now, appOrigin: "http://app.test" });
  await app.ready();
});

beforeEach(async () => {
  await redis.del(...SYMBOLS.map((symbol) => `fresh:${symbol}`), ...SYMBOLS.map((symbol) => `quote:${symbol}`));
  await redis.del(...["xetra", "tse", "us"].flatMap((market) => [`market:${market}:status`, `market:${market}:last_ok`]));
});

afterAll(async () => {
  await app.close();
  await cleanup();
  await redis.quit();
  await closeDb(db);
});

describe("quotes and instrument detail for EU/JP symbols (F-31, BR-174, BR-197)", () => {
  it("lists a XETRA universe symbol with its price scale and delayed freshness", async () => {
    await redis.hset(`fresh:${XETRA_SYM}`, { class: "delayed", asOf: FRESH_AS_OF });
    const { response, body } = await getJson(`/api/v1/quotes?group=${TEST_GROUP}`);
    expect(response.statusCode).toBe(HTTP.ok);
    expect(body.priceScales[XETRA_SYM]).toBe(CENT_PRICE_SCALE);
    expect(body.quotes.find((quote: { sym: string }) => quote.sym === XETRA_SYM)).toMatchObject({
      freshness: { class: "delayed", asOf: FRESH_AS_OF },
      ceil: 0,
      floor: 0,
    });
  });

  it("returns price scale 1 for a TSE symbol and a delayed LSE instrument detail", async () => {
    const quotes = await getJson(`/api/v1/quotes?symbols=${TSE_SYM}`);
    expect(quotes.body.priceScales[TSE_SYM]).toBe(1);
    const detail = await getJson(`/api/v1/instruments/${LSE_SYM}`);
    expect(detail.response.statusCode).toBe(HTTP.ok);
    expect(detail.body).toMatchObject({ symbol: LSE_SYM, market: "lse", currency: "GBP", priceClass: "delayed" });
  });
});

describe("bars for EU/JP symbols (F-31, BR-197)", () => {
  it("reads 15-minute bars from ohlcv_15m_delayed, aggregates 1h and refuses 1m", async () => {
    const bars15m = await getJson(`/api/v1/bars?symbol=${XETRA_SYM}&tf=15m`);
    expect(bars15m.response.statusCode).toBe(HTTP.ok);
    expect(bars15m.body.bars).toEqual([
      { time: String(BAR_1_MS), open: 23_000, high: 23_200, low: 22_900, close: 23_100, volume: 1_000 },
      { time: String(BAR_2_MS), open: 23_100, high: 23_400, low: 23_050, close: 23_350, volume: 2_000 },
    ]);
    const bars1h = await getJson(`/api/v1/bars?symbol=${XETRA_SYM}&tf=1h`);
    expect(bars1h.body.bars).toEqual([
      { time: String(BUCKET_1H_MS), open: 23_000, high: 23_400, low: 22_900, close: 23_350, volume: 3_000 },
    ]);
    const bars1m = await getJson(`/api/v1/bars?symbol=${XETRA_SYM}&tf=1m`);
    expect(bars1m.response.statusCode).toBe(HTTP.unprocessable);
    expect(bars1m.body).toMatchObject({ code: "INSTRUMENT_MARKET_UNSUPPORTED" });
  });

  it("serves TSE daily bars with the Tokyo date deciding the cache header", async () => {
    const daily = await getJson(`/api/v1/bars?symbol=${TSE_SYM}&tf=1D`);
    expect(daily.body).toMatchObject({ priceScale: 1, bars: [{ time: DAILY_DATE, close: 28_340 }] });
    // 10:00 UTC is 19:00 in Tokyo on 2031-03-03, so that date is still today there.
    const today = await getJson(`/api/v1/bars?symbol=${TSE_SYM}&tf=1D&to=2031-03-03`);
    expect(today.response.headers["cache-control"]).toBe("no-store");
  });
});

describe("international account detail reports every market's status (BR-176)", () => {
  it("returns marketStatuses with XETRA degraded in its session, TSE closed after its close, US unchanged", async () => {
    const userId = await createVerifiedTestUser(db, `status@${EMAIL_DOMAIN}`);
    const account = await openInternationalAccount(db, { userId, initialCash: INITIAL_USD, now: clock.now() });
    await db
      .insertInto("sessions")
      .values({ user_id: userId, token_hash: hashToken(SESSION_TOKEN), last_seen_at: clock.now(), created_at: clock.now(), ip: "10.0.0.1" })
      .execute();
    await redis.set("market:xetra:status", "degraded");
    await redis.set("market:tse:status", "degraded");
    const { response, body } = await getJson(`/api/v1/accounts/${account.id}`, { cookie: `gt_session=${SESSION_TOKEN}` });
    expect(response.statusCode).toBe(HTTP.ok);
    expect(body.marketStatuses.xetra).toBe("degraded");
    expect(body.marketStatuses.tse).toBe("closed");
    expect(body.marketStatuses.us).toBe(body.marketStatus);
    expect(Object.keys(body.marketStatuses).sort()).toEqual(["lse", "paris", "tse", "us", "xetra"]);
  });
});

const HOURS_TO_TOKYO_MORNING = Date.parse("2031-03-04T01:00:00Z") - Date.parse("2031-03-03T10:00:00Z");
const ORDER_QTY = 100;
const ORDER_PRICE = 28_340;

describe("orders of an international account list each exchange's own trading date (F-31)", () => {
  it("at 01:00 UTC lists today's TSE and XETRA orders (dated 03-04) and leaves yesterday's TSE order out", async () => {
    const token = "mej-orders-session-token";
    const userId = await createVerifiedTestUser(db, `orders@${EMAIL_DOMAIN}`);
    const account = await openInternationalAccount(db, { userId, initialCash: INITIAL_USD, now: clock.now() });
    await db
      .insertInto("sessions")
      .values({ user_id: userId, token_hash: hashToken(token), last_seen_at: clock.now(), created_at: clock.now(), ip: "10.0.0.1" })
      .execute();
    clock.advance(HOURS_TO_TOKYO_MORNING);
    const order = (id: string, input: { readonly symbol: string; readonly market: string; readonly tradingDate: string }) => ({
      account_id: account.id, client_order_id: id, symbol: input.symbol, market: input.market, type: "LO", side: "buy",
      qty: ORDER_QTY, limit_price: ORDER_PRICE, hold_price: ORDER_PRICE, held_cash_remaining: 0, request_fingerprint: id,
      placed_at: clock.now(), eligible_from: clock.now(), trading_date: input.tradingDate,
    });
    await db
      .insertInto("orders")
      .values([
        order("mej-tse-today", { symbol: TSE_SYM, market: "TSE", tradingDate: "2031-03-04" }),
        order("mej-tse-yesterday", { symbol: TSE_SYM, market: "TSE", tradingDate: "2031-03-03" }),
        order("mej-xetra-today", { symbol: XETRA_SYM, market: "XETRA", tradingDate: "2031-03-04" }),
      ])
      .execute();

    const { response, body } = await getJson(`/api/v1/accounts/${account.id}/orders`, { cookie: `gt_session=${token}` });

    expect(response.statusCode).toBe(HTTP.ok);
    const ids = (body.orders as { clientOrderId: string }[]).map((listed) => listed.clientOrderId).sort();
    expect(ids).toEqual(["mej-tse-today", "mej-xetra-today"]);
  });
});
