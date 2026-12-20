import {
  MARKET_BOARD_PAGE_SIZE,
  type MarketBoardResponse,
  type MarketOverviewResponse,
  type MarketPageRow,
  type SymbolOverviewResponse,
} from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { buildApp } from "../app.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const HTTP = { ok: 200, badRequest: 400, notFound: 404 } as const;
const CALENDAR_SOURCE = "test-mpg-s17";
const PREFIX = "MPG";

const VOD = `${PREFIX}VOD.L`;
const BTA = `${PREFIX}BTA.L`;
const HSBA = `${PREFIX}HSBA.L`;
const NOPRICE = `${PREFIX}NONE.L`;
/** A real symbol: its USD quote comes from the registry, not from the prefix. */
const COMPASS = "CPG.L";
const HALTED = `${PREFIX}HALT.L`;
const TSE_LIMIT = `${PREFIX}LIM.T`;
const IEX = `${PREFIX}IEX.US`;
const VN = `${PREFIX}V`;
const FILLER = Array.from({ length: 52 }, (_, index) => `${PREFIX}F${String(index)}.DE`);
const SYMBOLS = [VOD, BTA, HSBA, NOPRICE, HALTED, TSE_LIMIT, IEX, VN, ...FILLER];
const BENCHMARKS = [
  { symbol: "FTSE.L", market: "lse", currency: "GBP", price_scale: 2 },
  { symbol: "N225.T", market: "tse", currency: "JPY", price_scale: 1 },
] as const;

const LSE_OVERVIEW = "/market/lse/overview";
const TELECOM = "Telecoms";
const BANKS = "Banks";
/** Monday; Friday 2032-03-05 is the last closed session. */
const TODAY = "2032-03-08";
const LAST_SESSION = "2032-03-05";
const BEFORE_LAST = "2032-03-04";
const IN_SESSION = new Date("2032-03-08T10:00:00Z");
const AFTER_CLOSE = new Date("2032-03-08T16:30:00Z");
const WEEKEND = new Date("2032-03-06T12:00:00Z");
const HOUR_MS = 3_600_000;
const PENCE_DIVISOR = 100;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const clock = new FakeClock(WEEKEND);
let app: FastifyInstance;

interface SeedBar {
  readonly symbol: string;
  readonly date: string;
  readonly close: number;
  readonly volume: number;
}

function dailyRow({ symbol, date, close, volume }: SeedBar) {
  return { symbol, date, open: close, high: close, low: close, close, volume, source: "yahoo" };
}

async function clearCache(): Promise<void> {
  for (const pattern of ["mkt:ov:*", "sym:ov:*", "market:*", "fresh:MPG*"]) {
    const keys = await redis.keys(pattern);
    if (keys.length > 0) await redis.del(...keys);
  }
}

async function cleanupCompass(): Promise<void> {
  await db.deleteFrom("instrument_groups").where("symbol", "=", COMPASS).execute();
  await db.deleteFrom("ohlcv_1d").where("symbol", "=", COMPASS).execute();
  await db.deleteFrom("instruments").where("symbol", "=", COMPASS).execute();
  await db.deleteFrom("fx_rates").where("source", "=", CALENDAR_SOURCE).execute();
}

async function cleanup(): Promise<void> {
  await cleanupCompass();
  const symbols = [...SYMBOLS, ...BENCHMARKS.map((benchmark) => benchmark.symbol)];
  await db.deleteFrom("trading_calendar").where("source", "=", CALENDAR_SOURCE).execute();
  await db.deleteFrom("instrument_groups").where("symbol", "in", SYMBOLS).execute();
  await db.deleteFrom("corporate_actions").where("symbol", "in", SYMBOLS).execute();
  await db.deleteFrom("ohlcv_15m_delayed").where("symbol", "in", SYMBOLS).execute();
  await db.deleteFrom("ohlcv_1m").where("symbol", "in", SYMBOLS).execute();
  await db.deleteFrom("ohlcv_1d").where("symbol", "in", symbols).execute();
  await db.deleteFrom("instruments").where("symbol", "in", symbols).execute();
}

async function getJson<Body>(url: string): Promise<{ readonly status: number; readonly body: Body }> {
  const response = await app.inject({ method: "GET", url: `/api/v1${url}` });
  return { status: response.statusCode, body: response.json() as Body };
}

const ownRow = (rows: readonly MarketPageRow[], symbol: string) => rows.find((row) => row.symbol === symbol);

async function setClose(symbol: string, close: number): Promise<void> {
  await db.updateTable("ohlcv_1d").set({ close }).where("symbol", "=", symbol).where("date", "=", LAST_SESSION).execute();
}

const SEED = {
  vodClose: 11_000,
  vodPrevious: 10_000,
  btaClose: 9_000,
  volume: 100_000,
  hsbaVolume: 5_000_000,
  tseReference: 10_000,
  /** 1,000 yen reference: the published limit is ±300 yen. */
  tseCeiling: 13_000,
  iexFactor: 31,
  oldClose: 5_000,
} as const;

async function seedInstruments(): Promise<void> {
  const stock = { kind: "stock", status: "listed" } as const;
  const lse = { ...stock, exchange: "LSE", price_scale: 2, market: "lse", currency: "GBP" };
  await db
    .insertInto("instruments")
    .values([
      { ...lse, symbol: VOD, name: "MPG Vodafone", sector: TELECOM },
      { ...lse, symbol: BTA, name: "MPG BT", sector: TELECOM },
      { ...lse, symbol: HSBA, name: "MPG HSBC", sector: BANKS },
      { ...lse, symbol: NOPRICE, name: "MPG No price", sector: BANKS },
      { ...lse, symbol: HALTED, name: "MPG Halted", sector: BANKS },
      { ...stock, symbol: TSE_LIMIT, name: "MPG Limit", sector: "Auto", exchange: "TSE", price_scale: 1, market: "tse", currency: "JPY" },
      { ...stock, symbol: IEX, name: "MPG Iex", sector: "Tech", exchange: "NASDAQ", price_scale: 2, market: "us", currency: "USD" },
      { ...stock, symbol: VN, name: "MPG VN", exchange: "HOSE", price_scale: 0, market: "vn", currency: "VND" },
      ...FILLER.map((symbol) => ({
        ...stock, symbol, name: symbol, sector: "Filler", exchange: "XETRA", price_scale: 2, market: "xetra", currency: "EUR",
      })),
    ])
    .execute();
  await db
    .insertInto("instruments")
    .values(BENCHMARKS.map((benchmark) => ({ ...benchmark, name: benchmark.symbol, exchange: "INDEX", kind: "index", status: "listed" })))
    .onConflict((conflict) => conflict.column("symbol").doNothing())
    .execute();
  await db
    .insertInto("instrument_groups")
    .values([
      ...[VOD, BTA, HSBA, NOPRICE, HALTED].map((symbol) => ({ code: "LSE_UNIVERSE", symbol })),
      { code: "TSE_UNIVERSE", symbol: TSE_LIMIT },
      { code: "US_UNIVERSE", symbol: IEX },
      ...FILLER.map((symbol) => ({ code: "XETRA_UNIVERSE", symbol })),
    ])
    .execute();
}

async function seedBars(): Promise<void> {
  const { volume } = SEED;
  const oneYearAgo = "2031-03-05";
  await db
    .insertInto("ohlcv_1d")
    .values(
      [
        { symbol: VOD, date: oneYearAgo, close: SEED.oldClose, volume },
        { symbol: VOD, date: BEFORE_LAST, close: SEED.vodPrevious, volume },
        { symbol: VOD, date: LAST_SESSION, close: SEED.vodClose, volume },
        { symbol: BTA, date: BEFORE_LAST, close: SEED.vodPrevious, volume },
        { symbol: BTA, date: LAST_SESSION, close: SEED.btaClose, volume },
        { symbol: HSBA, date: BEFORE_LAST, close: SEED.vodPrevious, volume },
        { symbol: HSBA, date: LAST_SESSION, close: SEED.vodPrevious, volume: SEED.hsbaVolume },
        { symbol: HALTED, date: "2032-02-27", close: SEED.vodPrevious, volume },
        { symbol: HALTED, date: BEFORE_LAST, close: SEED.vodClose, volume },
        { symbol: TSE_LIMIT, date: BEFORE_LAST, close: SEED.tseReference, volume },
        { symbol: TSE_LIMIT, date: LAST_SESSION, close: SEED.tseCeiling, volume },
        { symbol: IEX, date: LAST_SESSION, close: SEED.vodPrevious, volume },
        { symbol: VN, date: LAST_SESSION, close: SEED.vodPrevious, volume },
        { symbol: "FTSE.L", date: BEFORE_LAST, close: SEED.vodPrevious, volume },
        { symbol: "FTSE.L", date: LAST_SESSION, close: SEED.vodClose, volume },
      ].map(dailyRow),
    )
    .execute();
}

async function seedCalendar(): Promise<void> {
  const rows = [
    { market: "lse", opens_at: new Date(`${TODAY}T08:00:00Z`), closes_at: new Date(`${TODAY}T16:30:00Z`), break_starts_at: null, break_ends_at: null },
    { market: "us", opens_at: new Date(`${TODAY}T14:30:00Z`), closes_at: new Date(`${TODAY}T21:00:00Z`), break_starts_at: null, break_ends_at: null },
    {
      market: "tse", opens_at: new Date(`${TODAY}T00:00:00Z`), closes_at: new Date(`${TODAY}T06:30:00Z`),
      break_starts_at: new Date(`${TODAY}T02:30:00Z`), break_ends_at: new Date(`${TODAY}T03:30:00Z`),
    },
  ];
  for (const { market, ...hours } of rows) {
    const values = { is_trading_day: true, ...hours, source: CALENDAR_SOURCE };
    await db
      .insertInto("trading_calendar")
      .values({ market, date: TODAY, ...values })
      .onConflict((conflict) => conflict.columns(["market", "date"]).doUpdateSet(values))
      .execute();
  }
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${String(TEST_VALKEY_DB)}; refusing to touch another db`);
  }
  await cleanup();
  await seedInstruments();
  await seedBars();
  await seedCalendar();
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: clock.now, appOrigin: "http://app.test" });
  await app.ready();
});

beforeEach(async () => {
  clock.advance(WEEKEND.getTime() - clock.now().getTime());
  await clearCache();
});

afterAll(async () => {
  await app.close();
  await clearCache();
  await cleanup();
  await redis.quit();
  await closeDb(db);
});

describe("GET /market/:market/overview (BR-200…203, BR-206)", () => {
  it("shows the last session with breadth, movers, index and a heatmap sized by traded value", async () => {
    const { status, body } = await getJson<MarketOverviewResponse>(LSE_OVERVIEW);
    expect(status).toBe(HTTP.ok);
    expect(body).toMatchObject({ market: "lse", sessionDate: LAST_SESSION, inSession: false, degraded: false });
    // HALTED has no bar on the shown session and NOPRICE has none at all: neither is counted.
    expect(body.breadth).toEqual({ up: 1, down: 1, unchanged: 1, limitUp: null, limitDown: null });
    expect(body.index).toMatchObject({ symbol: "FTSE.L", close: SEED.vodClose, returns: { "1D": 10, "1Y": null } });
    expect(body.heatmap.map((cell) => [cell.sector, cell.rows.map((row) => row.symbol)])).toEqual([
      [BANKS, [HSBA]],
      [TELECOM, [VOD, BTA]],
    ]);
    // 100,000 shares at 110.00 pence are 11,000,000 pence, under the £1,000,000 floor (BR-202).
    const vod = body.movers.value.find((row) => row.symbol === VOD);
    expect(vod?.tradedValueMinor).toBe((SEED.volume * SEED.vodClose) / PENCE_DIVISOR);
    expect(body.movers.gainers).toEqual([]);
  });

  it("counts TSE symbols closing at the daily limit", async () => {
    const { body } = await getJson<MarketOverviewResponse>("/market/tse/overview");
    expect(body.breadth).toMatchObject({ up: 1, limitUp: 1, limitDown: 0 });
  });

});

describe("market overview errors and cache (RFS9, H8)", () => {
  it("RFS9 answers 404 MARKET_NOT_FOUND for vn and unknown markets", async () => {
    for (const market of ["vn", "zz"]) {
      const { status, body } = await getJson(`/market/${market}/overview`);
      expect(status).toBe(HTTP.notFound);
      expect(body).toMatchObject({ code: "MARKET_NOT_FOUND" });
    }
  });

  it("RFS9 serves the second call from Valkey", async () => {
    const first = await getJson<MarketOverviewResponse>(LSE_OVERVIEW);
    await setClose(VOD, SEED.oldClose);
    try {
      expect((await getJson(LSE_OVERVIEW)).body).toEqual(first.body);
      await clearCache();
      expect((await getJson<MarketOverviewResponse>(LSE_OVERVIEW)).body.breadth.down).toBe(1 + 1);
    } finally {
      await setClose(VOD, SEED.vodClose);
    }
  });

  it("computes from the database when Valkey is down (H8)", async () => {
    const broken = new Redis(TEST_VALKEY_URL, { lazyConnect: true, enableOfflineQueue: false, retryStrategy: () => null });
    broken.disconnect();
    const degradedApp = buildApp({
      db, redis: broken, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: clock.now, appOrigin: "http://app.test",
    });
    try {
      const response = await degradedApp.inject({ method: "GET", url: "/api/v1/market/lse/overview" });
      expect(response.statusCode).toBe(HTTP.ok);
      expect(response.json()).toMatchObject({ sessionDate: LAST_SESSION, degraded: false });
    } finally {
      await degradedApp.close();
    }
  });
});

describe("in-session figures (RFS7, BR-201)", () => {
  const BAR_START = new Date(`${TODAY}T09:15:00Z`);
  const LIVE = { open: 11_100, high: 12_200, low: 11_050, close: 12_100, volume: 1_000_000 };

  it("overrides the daily bar with today's 15-minute bars and compares with the last close", async () => {
    await db.insertInto("ohlcv_15m_delayed").values({ symbol: VOD, ts: BAR_START, ...LIVE }).execute();
    clock.advance(IN_SESSION.getTime() - clock.now().getTime());
    await redis.hset(`fresh:${VOD}`, { class: "delayed", asOf: BAR_START.toISOString() });
    try {
      const { body } = await getJson<MarketOverviewResponse>(LSE_OVERVIEW);
      expect(body).toMatchObject({ sessionDate: TODAY, inSession: true });
      // Only VOD has traded today: the others keep a price but leave breadth.
      expect(body.breadth).toMatchObject({ up: 1, down: 0, unchanged: 0 });
      expect(body.movers.gainers.map((row) => row.symbol)).toEqual([VOD]);
      expect(ownRow(body.movers.gainers, VOD)).toMatchObject({
        price: LIVE.close, previousClose: SEED.vodClose, changePct: 10, volume: LIVE.volume, freshness: "delayed",
      });
      const { body: symbol } = await getJson<SymbolOverviewResponse>(`/instruments/${VOD}/overview`);
      expect(symbol).toMatchObject({ sessionDate: TODAY, inSession: true, returns: { "1D": 10 } });
      expect(symbol.stats).toMatchObject({ open: LIVE.open, dayHigh: LIVE.high, dayLow: LIVE.low, previousClose: SEED.vodClose });
    } finally {
      await db.deleteFrom("ohlcv_15m_delayed").where("symbol", "=", VOD).execute();
    }
  });

  it("goes back to the last daily bar after the close, until the daily job stores today's", async () => {
    await db.insertInto("ohlcv_15m_delayed").values({ symbol: VOD, ts: BAR_START, ...LIVE }).execute();
    clock.advance(AFTER_CLOSE.getTime() - clock.now().getTime());
    try {
      const { body } = await getJson<MarketOverviewResponse>(LSE_OVERVIEW);
      expect(body).toMatchObject({ sessionDate: LAST_SESSION, inSession: false });
    } finally {
      await db.deleteFrom("ohlcv_15m_delayed").where("symbol", "=", VOD).execute();
    }
  });

  it("uses IEX minutes for prices but never shows their partial volume", async () => {
    const start = new Date(`${TODAY}T15:00:00Z`);
    await db.insertInto("ohlcv_1m").values({ symbol: IEX, ts: start, ...LIVE }).execute();
    clock.advance(start.getTime() + HOUR_MS - clock.now().getTime());
    try {
      const { body } = await getJson<MarketOverviewResponse>("/market/us/overview");
      expect(ownRow(body.movers.value, IEX)).toMatchObject({
        price: LIVE.close,
        volume: null,
        tradedValueMinor: LIVE.close * LIVE.volume * SEED.iexFactor,
      });
      const { body: symbol } = await getJson<SymbolOverviewResponse>(`/instruments/${IEX}/overview`);
      expect(symbol.stats).toMatchObject({ dayHigh: LIVE.high, volume: null });
    } finally {
      await db.deleteFrom("ohlcv_1m").where("symbol", "=", IEX).execute();
    }
  });
});

describe("GET /market/:market/board (BR-200, BR-206)", () => {
  const symbolsOf = (body: MarketBoardResponse) => body.rows.map((row) => row.symbol);

  it("sorts by change with symbols lacking a change last, in both directions", async () => {
    const descending = await getJson<MarketBoardResponse>("/market/lse/board?sort=changePct&dir=desc");
    expect(symbolsOf(descending.body)).toEqual([VOD, HSBA, BTA, HALTED, NOPRICE]);
    const ascending = await getJson<MarketBoardResponse>("/market/lse/board?sort=changePct&dir=asc");
    expect(symbolsOf(ascending.body)).toEqual([BTA, HSBA, VOD, HALTED, NOPRICE]);
    expect(ownRow(ascending.body.rows, NOPRICE)).toMatchObject({ price: null, changePct: null, volume: null });
    expect(ownRow(ascending.body.rows, HALTED)).toMatchObject({ price: SEED.vodClose, changePct: null, volume: null });
  });

  it("filters by sector and lists every sector of the basket", async () => {
    const { body } = await getJson<MarketBoardResponse>(`/market/lse/board?sector=${TELECOM}`);
    expect(symbolsOf(body)).toEqual([BTA, VOD]);
    expect(body).toMatchObject({ total: 2, pageCount: 1, sectors: [BANKS, TELECOM] });
  });

  it("pages 50 rows at a time and answers an empty page past the end", async () => {
    const second = await getJson<MarketBoardResponse>("/market/xetra/board?page=2");
    expect(second.body).toMatchObject({ page: 2, pageCount: 2, total: FILLER.length });
    expect(second.body.rows).toHaveLength(FILLER.length - MARKET_BOARD_PAGE_SIZE);
    expect((await getJson<MarketBoardResponse>("/market/xetra/board?page=9")).body.rows).toEqual([]);
    expect((await getJson("/market/xetra/board?page=0")).status).toBe(HTTP.badRequest);
  });

  it("answers 404 for a market without a page", async () => {
    expect((await getJson("/market/vn/board")).status).toBe(HTTP.notFound);
  });
});

describe("GET /instruments/:symbol/overview (BR-204…206)", () => {
  it("computes returns, range, yield and split from stored bars and corporate actions", async () => {
    const action = { source: "yahoo", status: "single_source", symbol: VOD };
    await db
      .insertInto("corporate_actions")
      .values([
        { ...action, kind: "cash_dividend", ex_date: "2031-11-20", payment_date: "2031-11-27", cash_per_share: 275, cash_per_share_scale: 2 },
        { ...action, kind: "split", ex_date: "2030-01-10", ratio_numerator: 2, ratio_denominator: 1 },
      ])
      .execute();
    const { status, body } = await getJson<SymbolOverviewResponse>(`/instruments/${VOD}/overview`);
    expect(status).toBe(HTTP.ok);
    expect(body).toMatchObject({ symbol: VOD, market: "lse", exchange: "LSE", sector: TELECOM, currency: "GBP", priceScale: 2 });
    expect(body.returns).toMatchObject({ "1D": 10, "1Y": 120, "5Y": null });
    // 2.75 p on 110.00 p.
    expect(body.stats).toMatchObject({
      high52w: SEED.vodClose,
      previousClose: SEED.vodPrevious,
      dividendYieldTtmPct: 2.5,
      lastSplit: { exDate: "2030-01-10", numerator: 2, denominator: 1 },
      beta1y: null,
      avgVolume20: null,
    });
    expect(body.corporateActions.map((entry) => entry.kind)).toEqual(["cash_dividend", "split"]);
    expect(body.peers.map((row) => row.symbol)).toEqual([BTA]);
  });

  it("leaves the dividend yield empty when no dividend was ever stored, instead of claiming 0%", async () => {
    const { body } = await getJson<SymbolOverviewResponse>(`/instruments/${BTA}/overview`);
    expect(body.stats.previousClose).toBe(SEED.vodPrevious);
    expect(body.stats.dividendYieldTtmPct).toBeNull();
  });

  it("gives the next session with the TSE lunch break", async () => {
    const { body } = await getJson<SymbolOverviewResponse>(`/instruments/${TSE_LIMIT}/overview`);
    expect(body.sessionHours).toEqual({
      date: TODAY,
      opensAt: `${TODAY}T00:00:00.000Z`,
      closesAt: `${TODAY}T06:30:00.000Z`,
      breakStartsAt: `${TODAY}T02:30:00.000Z`,
      breakEndsAt: `${TODAY}T03:30:00.000Z`,
    });
  });
});

describe("GET /instruments/:symbol/overview with missing data", () => {
  it("is all null for a symbol without any stored price", async () => {
    const { body } = await getJson<SymbolOverviewResponse>(`/instruments/${NOPRICE}/overview`);
    expect(body.sessionDate).toBeNull();
    expect(Object.values(body.returns).every((value) => value === null)).toBe(true);
    expect(Object.values(body.stats).every((value) => value === null)).toBe(true);
  });

  it("answers for a VN symbol, without peers, and 404 for an unknown one", async () => {
    const { status, body } = await getJson<SymbolOverviewResponse>(`/instruments/${VN}/overview`);
    expect(status).toBe(HTTP.ok);
    expect(body).toMatchObject({ market: "vn", sector: null, peers: [], sessionHours: null, inSession: false });
    const unknown = await getJson(`/instruments/${PREFIX}NOPE/overview`);
    expect(unknown.status).toBe(HTTP.notFound);
    expect(unknown.body).toMatchObject({ code: "INSTRUMENT_NOT_FOUND" });
  });
});

describe("LSE line that trades in USD (BR-172, BR-202)", () => {
  const COMPASS_CLOSE = 3_600;
  const COMPASS_VOLUME = 100_000;
  /** 100,000 x 36.00 $ = 360,000,000 cents; at 1.25 $ per pound that is 288,000,000 pence. */
  const COMPASS_VALUE_PENCE = 288_000_000;

  it("ranks the symbol by its value in pence and prices its overview in USD", async () => {
    await db
      .insertInto("instruments")
      .values({ symbol: COMPASS, name: "Compass", kind: "stock", status: "listed", exchange: "LSE", price_scale: 2, market: "lse", currency: "USD", sector: "Food" })
      .execute();
    await db.insertInto("instrument_groups").values({ code: "LSE_UNIVERSE", symbol: COMPASS }).execute();
    await db
      .insertInto("ohlcv_1d")
      .values([BEFORE_LAST, LAST_SESSION].map((date) => dailyRow({ symbol: COMPASS, date, close: COMPASS_CLOSE, volume: COMPASS_VOLUME })))
      .execute();
    const rates = { EURUSD: "1.10000000", GBPUSD: "1.25000000", USDJPY: "150.00000000" };
    await db
      .insertInto("fx_rates")
      .values(Object.entries(rates).map(([pair, rate]) => ({ pair, rate, ts: WEEKEND, source: CALENDAR_SOURCE })))
      .execute();
    try {
      const { body } = await getJson<MarketOverviewResponse>(LSE_OVERVIEW);
      expect(ownRow(body.movers.value, COMPASS)).toMatchObject({ price: COMPASS_CLOSE, tradedValueMinor: COMPASS_VALUE_PENCE });
      const overview = await getJson<SymbolOverviewResponse>(`/instruments/${COMPASS}/overview`);
      expect(overview.body).toMatchObject({ currency: "USD", market: "lse" });
    } finally {
      await cleanupCompass();
    }
  });
});
