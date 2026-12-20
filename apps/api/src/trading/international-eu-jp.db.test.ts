import type { InternationalMarket, WalletCurrency } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createCompetitionAccount,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  postJournal,
  reconcileAccount,
} from "@gemtrade/trading-store";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import { disqualifySeasonEntry } from "../seasons/queries.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-intl-s16.example";
const PREFIX = "IEJ";
const XETRA_SYM = `${PREFIX}A.DE`;
const LSE_SYM = `${PREFIX}B.L`;
const PARIS_SYM = `${PREFIX}C.PA`;
const TSE_SYM = `${PREFIX}D.T`;
const TSE_NO_CLOSE_SYM = `${PREFIX}E.T`;
const XETRA_OUT_SYM = `${PREFIX}F.DE`;
/** A real symbol: its USD quote comes from the registry, not from the prefix. */
const LSE_USD_SYM = "CPG.L";
const LSE_INDEX = "FTSE.L";
const ALL_SYMBOLS = [LSE_INDEX, LSE_USD_SYM, XETRA_SYM, LSE_SYM, PARIS_SYM, TSE_SYM, TSE_NO_CLOSE_SYM, XETRA_OUT_SYM];
const TEST_SOURCE = "test-s16-api";
const OPEN_INTL_PATH = "/trading/accounts/international";

const SESSION_DATE = "2031-03-03";
const PREVIOUS_SESSION_DATE = "2031-02-28";
const EU_OPEN = "2031-03-03T08:00:00.000Z";
const EU_CLOSE = "2031-03-03T16:30:00.000Z";
const TSE_OPEN = "2031-03-03T00:00:00.000Z";
const TSE_BREAK_START = "2031-03-03T02:30:00.000Z";
const TSE_BREAK_END = "2031-03-03T03:30:00.000Z";
const TSE_CLOSE = "2031-03-03T06:30:00.000Z";
const TSE_MORNING_MS = Date.parse("2031-03-03T01:00:00.000Z");
const TSE_LUNCH_MS = Date.parse("2031-03-03T02:45:00.000Z");
const EU_MORNING_MS = Date.parse("2031-03-03T09:00:00.000Z");
const FRESH_LAST_OK = { tse: "2031-03-03T00:59:00Z", eu: "2031-03-03T08:59:00Z" } as const;

const EUR_GRANT = 2_000_000;
const GBP_GRANT = 1_000_000;
const JPY_GRANT = 10_000_000;
const TSE_PRICE = 28_340;
const TSE_OUT_OF_BAND = 33_350;
const TSE_LOT = 100;
const TSE_ODD_LOT = 150;
const TSE_HOLD = 283_684;
const LSE_PRICE = 123_450;
const LSE_QTY = 10;
const LSE_HOLD = 12_440;
const LSE_USD_PRICE = 3_633;
const LSE_USD_HOLD = 36_560; // 10 x (3 633 + 4 fee + 19 stamp duty) cents
const EU_PRICE = 65_000;
const EU_QTY = 10;
const PARIS_FTT_HOLD = 653_250;
const XETRA_HOLD = 650_650;
const HELD_SHARES = 5;
const SEASON_NAME = "IEJ season";
const SEASON_GBP = 1_000_000;
const SEASON_JPY = 15_000_000;
const PENCE_DIVISOR = 100;
const FIVE_PERCENT = 0.05;
// eslint-disable-next-line no-magic-numbers -- closes 10 000 then 10 100, rebased to 100
const INDEX_SERIES = [100, 101];
const INDEX_BASE = 10_000;
const INDEX_CLOSE = 10_100;
const HTTP = { ok: 200, created: 201, notFound: 404, unprocessable: 422 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let marketNowMs = TSE_MORNING_MS;

async function call(method: InjectOptions["method"], path: string, options: { readonly body?: object; readonly cookie: string }) {
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers: { origin: APP_ORIGIN, cookie: options.cookie },
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function createUserCookie(name: string): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-${name}-${String(Date.now())}-${String(Math.random())}`;
  const now = new Date(marketNowMs);
  await db
    .insertInto("sessions")
    .values({ user_id: userId, token_hash: hashToken(token), last_seen_at: now, created_at: now, ip: "10.0.0.1" })
    .execute();
  return `gt_session=${token}`;
}

async function grant(accountId: string, input: { readonly unit: string; readonly bucket: "cash.available" | "sec.available"; readonly amount: number }): Promise<void> {
  await db.transaction().execute(async (trx) =>
    postJournal(trx, {
      accountId,
      kind: "corporate_action",
      refType: "account",
      refId: accountId,
      tradingDate: SESSION_DATE,
      occurredAt: new Date(marketNowMs),
      idempotencyKey: `iej-grant:${accountId}:${input.unit}`,
      postings: [
        { accountId, bucket: input.bucket, unit: input.unit, amount: input.amount, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: input.unit, amount: -input.amount, availableOn: null },
      ],
    }),
  );
}

async function openFundedAccount(name: string): Promise<{ readonly cookie: string; readonly accountId: string }> {
  const cookie = await createUserCookie(name);
  const response = await call("POST", OPEN_INTL_PATH, { cookie });
  expect(response.statusCode).toBe(HTTP.created);
  const accountId = (response.json() as { account: { id: string } }).account.id;
  const grants: ReadonlyArray<readonly [WalletCurrency, number]> = [["EUR", EUR_GRANT], ["GBP", GBP_GRANT], ["JPY", JPY_GRANT]];
  for (const [unit, amount] of grants) {
    await grant(accountId, { unit, bucket: "cash.available", amount });
  }
  return { cookie, accountId };
}

async function placeBuy(account: { readonly cookie: string; readonly accountId: string }, order: { readonly id: string; readonly symbol: string; readonly quantity: number; readonly limitPrice: number }) {
  return call("POST", `/accounts/${account.accountId}/orders`, {
    cookie: account.cookie,
    body: { clientOrderId: order.id, symbol: order.symbol, side: "buy", type: "LO", quantity: order.quantity, limitPrice: order.limitPrice },
  });
}

async function walletHeld(account: { readonly cookie: string; readonly accountId: string }, currency: WalletCurrency): Promise<number> {
  const detail = await call("GET", `/accounts/${account.accountId}`, { cookie: account.cookie });
  const wallets = (detail.json() as { wallets: Array<{ currency: string; held: number }> }).wallets;
  return wallets.find((wallet) => wallet.currency === currency)?.held ?? Number.NaN;
}

async function openSeasonAccount(name: string, season: { readonly market: InternationalMarket; readonly initialCash: number }) {
  const cookie = await createUserCookie(name);
  const { id: userId } = await db.selectFrom("users").select("id").where("email", "=", `${name}@${DOMAIN}`).executeTakeFirstOrThrow();
  const { id: seasonId } = await db
    .insertInto("seasons")
    .values({ name: SEASON_NAME, market: season.market, starts_on: PREVIOUS_SESSION_DATE, ends_on: "2031-03-28", account_kind: "international", initial_cash: season.initialCash })
    .returning("id")
    .executeTakeFirstOrThrow();
  const account = await db.transaction().execute((trx) =>
    createCompetitionAccount(trx, { userId, seasonId, kind: "international", ...season, now: new Date(marketNowMs) }),
  );
  return { cookie, accountId: account.id, seasonId, userId };
}

const CALENDAR_ROWS: ReadonlyArray<{ market: InternationalMarket; opens: string; closes: string; breakStart: string | null; breakEnd: string | null }> = [
  { market: "xetra", opens: EU_OPEN, closes: EU_CLOSE, breakStart: null, breakEnd: null },
  { market: "lse", opens: EU_OPEN, closes: EU_CLOSE, breakStart: null, breakEnd: null },
  { market: "paris", opens: EU_OPEN, closes: EU_CLOSE, breakStart: null, breakEnd: null },
  { market: "tse", opens: TSE_OPEN, closes: TSE_CLOSE, breakStart: TSE_BREAK_START, breakEnd: TSE_BREAK_END },
];

async function seedCalendars(): Promise<void> {
  for (const row of CALENDAR_ROWS) {
    const values = {
      is_trading_day: true,
      opens_at: new Date(row.opens),
      closes_at: new Date(row.closes),
      break_starts_at: row.breakStart === null ? null : new Date(row.breakStart),
      break_ends_at: row.breakEnd === null ? null : new Date(row.breakEnd),
      source: TEST_SOURCE,
    };
    await db
      .insertInto("trading_calendar")
      .values({ market: row.market, date: SESSION_DATE, ...values })
      .onConflict((oc) => oc.columns(["market", "date"]).doUpdateSet(values))
      .execute();
  }
}

async function seedInstruments(): Promise<void> {
  const stock = { kind: "stock", status: "listed" } as const;
  await db
    .insertInto("instruments")
    .values([
      { ...stock, symbol: XETRA_SYM, exchange: "XETRA", name: "IEJ SAP", price_scale: 2, market: "xetra", currency: "EUR" },
      { ...stock, symbol: XETRA_OUT_SYM, exchange: "XETRA", name: "IEJ Out", price_scale: 2, market: "xetra", currency: "EUR" },
      { ...stock, symbol: LSE_SYM, exchange: "LSE", name: "IEJ Vodafone", price_scale: 2, market: "lse", currency: "GBP" },
      { ...stock, symbol: LSE_USD_SYM, exchange: "LSE", name: "Compass", price_scale: 2, market: "lse", currency: "USD" },
      { kind: "index", status: "listed", symbol: LSE_INDEX, exchange: "INDEX", name: "FTSE 100", price_scale: 2, market: "lse", currency: "GBP" },
      { ...stock, symbol: PARIS_SYM, exchange: "EPA", name: "IEJ LVMH", price_scale: 2, market: "paris", currency: "EUR", ftt: true },
      { ...stock, symbol: TSE_SYM, exchange: "TSE", name: "IEJ Toyota", price_scale: 1, market: "tse", currency: "JPY" },
      { ...stock, symbol: TSE_NO_CLOSE_SYM, exchange: "TSE", name: "IEJ New", price_scale: 1, market: "tse", currency: "JPY" },
    ])
    .execute();
  await db
    .insertInto("instrument_groups")
    .values([
      { code: "XETRA_UNIVERSE", symbol: XETRA_SYM },
      { code: "LSE_UNIVERSE", symbol: LSE_SYM },
      { code: "LSE_UNIVERSE", symbol: LSE_USD_SYM },
      { code: "PARIS_UNIVERSE", symbol: PARIS_SYM },
      { code: "TSE_UNIVERSE", symbol: TSE_SYM },
      { code: "TSE_UNIVERSE", symbol: TSE_NO_CLOSE_SYM },
    ])
    .execute();
  await db
    .insertInto("ohlcv_1d")
    .values({ symbol: TSE_SYM, date: PREVIOUS_SESSION_DATE, open: TSE_PRICE, high: TSE_PRICE, low: TSE_PRICE, close: TSE_PRICE, volume: 1, source: TEST_SOURCE })
    .execute();
}

async function cleanup(): Promise<void> {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("seasons").where("name", "=", SEASON_NAME).execute();
  await db.deleteFrom("instrument_groups").where("symbol", "in", ALL_SYMBOLS).execute();
  await db.deleteFrom("ohlcv_1d").where("symbol", "in", ALL_SYMBOLS).execute();
  await db.deleteFrom("latest_prices").where("symbol", "in", ALL_SYMBOLS).execute();
  await db.deleteFrom("trading_calendar").where("source", "=", TEST_SOURCE).execute();
  await deleteTestInstruments(db, PREFIX);
  await deleteTestInstruments(db, LSE_USD_SYM);
  await deleteTestInstruments(db, LSE_INDEX);
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${String(TEST_VALKEY_DB)}; refusing to flush another db`);
  }
  await cleanup();
  await seedCalendars();
  await seedInstruments();
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => new Date(marketNowMs),
    marketClock: () => new Date(marketNowMs),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
});

beforeEach(async () => {
  marketNowMs = TSE_MORNING_MS;
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  await redis.mset({
    "market:tse:status": "open",
    "market:tse:last_ok": FRESH_LAST_OK.tse,
    "market:xetra:status": "open",
    "market:xetra:last_ok": FRESH_LAST_OK.eu,
    "market:lse:status": "open",
    "market:lse:last_ok": FRESH_LAST_OK.eu,
    "market:paris:status": "open",
    "market:paris:last_ok": FRESH_LAST_OK.eu,
  });
});

afterAll(async () => {
  await app.close();
  await cleanup();
  await redis.flushdb();
  await redis.quit();
  await closeDb(db);
});

describe("TSE order acceptance (BR-178, D9)", () => {
  it("accepts 100 shares at the previous close and holds yen per lot with the fee", async () => {
    const account = await openFundedAccount("tse-ok");
    const response = await placeBuy(account, { id: "tse-1", symbol: TSE_SYM, quantity: TSE_LOT, limitPrice: TSE_PRICE });
    expect(response.statusCode).toBe(HTTP.created);
    expect(response.json()).toMatchObject({ status: "open", tradingDate: SESSION_DATE, symbol: TSE_SYM });
    expect(await walletHeld(account, "JPY")).toBe(TSE_HOLD);
    expect(await reconcileAccount(db, account.accountId)).toEqual([]);
  });

  it.each([
    { name: "RFE2 150 shares", symbol: TSE_SYM, quantity: TSE_ODD_LOT, limitPrice: TSE_PRICE, code: "ORDER_QUANTITY_LOT_INVALID" },
    { name: "RFE3 a price above the ceiling", symbol: TSE_SYM, quantity: TSE_LOT, limitPrice: TSE_OUT_OF_BAND, code: "ORDER_PRICE_OUT_OF_BAND" },
    { name: "RFE3 a symbol without a previous close", symbol: TSE_NO_CLOSE_SYM, quantity: TSE_LOT, limitPrice: TSE_PRICE, code: "ORDER_PRICE_LIMITS_UNAVAILABLE" },
  ])("rejects $name with $code", async ({ name, symbol, quantity, limitPrice, code }) => {
    const account = await openFundedAccount(`tse-${name.replaceAll(" ", "-")}`);
    const response = await placeBuy(account, { id: `tse-${code}`, symbol, quantity, limitPrice });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code });
  });

  it("RFE6 rejects an order placed during the lunch break as session closed", async () => {
    const account = await openFundedAccount("tse-lunch");
    marketNowMs = TSE_LUNCH_MS;
    const response = await placeBuy(account, { id: "tse-lunch", symbol: TSE_SYM, quantity: TSE_LOT, limitPrice: TSE_PRICE });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_SESSION_CLOSED", detail: "TSE market session is closed (CLOSED)." });
  });
});

describe("EU order acceptance (BR-178, BR-181, BR-190)", () => {
  beforeEach(() => {
    marketNowMs = EU_MORNING_MS;
  });

  it("RFE1 holds pence per share with fee and stamp duty on LSE", async () => {
    const account = await openFundedAccount("lse-ok");
    const response = await placeBuy(account, { id: "lse-1", symbol: LSE_SYM, quantity: LSE_QTY, limitPrice: LSE_PRICE });
    expect(response.statusCode).toBe(HTTP.created);
    expect(await walletHeld(account, "GBP")).toBe(LSE_HOLD);
  });

  it("adds the French FTT for a flagged Paris stock and nothing on XETRA", async () => {
    const account = await openFundedAccount("eu-ftt");
    const paris = await placeBuy(account, { id: "paris-1", symbol: PARIS_SYM, quantity: EU_QTY, limitPrice: EU_PRICE });
    expect(paris.statusCode).toBe(HTTP.created);
    expect(await walletHeld(account, "EUR")).toBe(PARIS_FTT_HOLD);
    const xetra = await placeBuy(account, { id: "xetra-1", symbol: XETRA_SYM, quantity: EU_QTY, limitPrice: EU_PRICE });
    expect(xetra.statusCode).toBe(HTTP.created);
    expect(await walletHeld(account, "EUR")).toBe(PARIS_FTT_HOLD + XETRA_HOLD);
  });

  it("RFE7 rejects XETRA while its feed is degraded and still accepts LSE", async () => {
    const account = await openFundedAccount("eu-degraded");
    await redis.set("market:xetra:status", "degraded");
    const xetra = await placeBuy(account, { id: "deg-x", symbol: XETRA_SYM, quantity: EU_QTY, limitPrice: EU_PRICE });
    expect(xetra.statusCode).toBe(HTTP.unprocessable);
    expect(xetra.json()).toMatchObject({
      code: "ORDER_MARKET_DEGRADED",
      detail: "XETRA market data feed is degraded; new orders are temporarily rejected.",
    });
    const lse = await placeBuy(account, { id: "deg-l", symbol: LSE_SYM, quantity: LSE_QTY, limitPrice: LSE_PRICE });
    expect(lse.statusCode).toBe(HTTP.created);
  });

});

describe("EU wallet and basket guards (BR-171, BR-190)", () => {
  beforeEach(() => {
    marketNowMs = EU_MORNING_MS;
  });

  it("BR-190 never pays EUR orders from the USD wallet", async () => {
    const cookie = await createUserCookie("eu-no-eur");
    const opened = await call("POST", OPEN_INTL_PATH, { cookie });
    const accountId = (opened.json() as { account: { id: string } }).account.id;
    const response = await placeBuy({ cookie, accountId }, { id: "no-eur", symbol: XETRA_SYM, quantity: 1, limitPrice: EU_PRICE });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.json()).toMatchObject({ code: "ORDER_CASH_INSUFFICIENT" });
  });

  it("BR-171 refuses a buy outside the XETRA basket but sells a held position", async () => {
    const account = await openFundedAccount("eu-basket");
    await grant(account.accountId, { unit: XETRA_OUT_SYM, bucket: "sec.available", amount: HELD_SHARES });
    const buy = await placeBuy(account, { id: "out-buy", symbol: XETRA_OUT_SYM, quantity: 1, limitPrice: EU_PRICE });
    expect(buy.statusCode).toBe(HTTP.unprocessable);
    expect(buy.json()).toMatchObject({ code: "ORDER_INSTRUMENT_OUT_OF_BASKET" });
    const sell = await call("POST", `/accounts/${account.accountId}/orders`, {
      cookie: account.cookie,
      body: { clientOrderId: "out-sell", symbol: XETRA_OUT_SYM, side: "sell", type: "LO", quantity: HELD_SHARES, limitPrice: EU_PRICE },
    });
    expect(sell.statusCode).toBe(HTTP.created);
  });
});

describe("LSE line that trades in USD (BR-172, BR-190)", () => {
  beforeEach(() => {
    marketNowMs = EU_MORNING_MS;
  });

  it("names USD in the trading info, holds cents in the USD wallet and releases them on cancel", async () => {
    const account = await openFundedAccount("lse-usd");
    const info = await call("GET", `/instruments/${LSE_USD_SYM}/trading-info`, { cookie: account.cookie });
    expect(info.statusCode).toBe(HTTP.ok);
    expect(info.json()).toMatchObject({ international: { market: "lse", currency: "USD", priceDivisor: 1 } });

    const placed = await placeBuy(account, { id: "lse-usd-1", symbol: LSE_USD_SYM, quantity: LSE_QTY, limitPrice: LSE_USD_PRICE });
    expect(placed.statusCode).toBe(HTTP.created);
    expect(await walletHeld(account, "USD")).toBe(LSE_USD_HOLD);
    expect(await walletHeld(account, "GBP")).toBe(0);

    const orderId = (placed.json() as { id: string }).id;
    const cancelled = await call("POST", `/accounts/${account.accountId}/orders/${orderId}/cancel`, { cookie: account.cookie });
    expect(cancelled.statusCode).toBe(HTTP.ok);
    expect(await walletHeld(account, "USD")).toBe(0);
    expect(await reconcileAccount(db, account.accountId)).toEqual([]);
  });
});

describe("season accounts trade one market in one currency (BR-199)", () => {
  beforeEach(() => {
    marketNowMs = EU_MORNING_MS;
  });

  it("accepts an LSE symbol quoted in pence and returns a single GBP wallet", async () => {
    const account = await openSeasonAccount("season-lse", { market: "lse", initialCash: SEASON_GBP });
    const placed = await placeBuy(account, { id: "s-lse", symbol: LSE_SYM, quantity: LSE_QTY, limitPrice: LSE_PRICE });
    expect(placed.statusCode).toBe(HTTP.created);
    const detail = await call("GET", `/accounts/${account.accountId}`, { cookie: account.cookie });
    expect(detail.json()).toMatchObject({
      wallets: [{ currency: "GBP", available: SEASON_GBP - LSE_HOLD, held: LSE_HOLD }],
      navUsdCents: null,
      season: { market: "lse", currency: "GBP", navMinor: SEASON_GBP },
    });
    expect(await reconcileAccount(db, account.accountId)).toEqual([]);
  });

  it.each([
    { name: "a symbol of another exchange", symbol: XETRA_SYM, limitPrice: EU_PRICE },
    { name: "an LSE line quoted in USD", symbol: LSE_USD_SYM, limitPrice: LSE_USD_PRICE },
  ])("refuses $name with SEASON_MARKET_MISMATCH", async ({ symbol, limitPrice }) => {
    const account = await openSeasonAccount(`season-no-${symbol.toLowerCase()}`, { market: "lse", initialCash: SEASON_GBP });
    const refused = await placeBuy(account, { id: "s-refused", symbol, quantity: 1, limitPrice });
    expect(refused.statusCode).toBe(HTTP.unprocessable);
    expect(refused.json()).toMatchObject({ code: "SEASON_MARKET_MISMATCH" });
  });

  it("never exchanges the money of a season account", async () => {
    const account = await openSeasonAccount("season-fx", { market: "lse", initialCash: SEASON_GBP });
    const exchange = await call("POST", "/trading/fx-orders", {
      cookie: account.cookie,
      body: { clientOrderId: "s-fx", from: "GBP", to: "USD", amount: 1000 },
    });
    expect(exchange.statusCode).toBe(HTTP.notFound);
    expect(await walletHeld(account, "GBP")).toBe(0);
  });

});

describe("season accounts in their own currency (BR-199)", () => {
  beforeEach(() => {
    marketNowMs = EU_MORNING_MS;
  });

  it("reports performance in the season currency against the market's own index", async () => {
    const account = await openSeasonAccount("season-perf", { market: "lse", initialCash: SEASON_GBP });
    await grant(account.accountId, { unit: LSE_SYM, bucket: "sec.available", amount: LSE_QTY });
    const bar = { symbol: LSE_SYM, date: PREVIOUS_SESSION_DATE, open: LSE_PRICE, high: LSE_PRICE, low: LSE_PRICE, close: LSE_PRICE, volume: 1, source: TEST_SOURCE };
    const index = { ...bar, symbol: LSE_INDEX, open: INDEX_BASE, high: INDEX_CLOSE, low: INDEX_BASE, close: INDEX_BASE };
    await db.insertInto("ohlcv_1d").values([bar, index, { ...index, date: SESSION_DATE, close: INDEX_CLOSE }]).execute();
    const nav = { account_id: account.accountId, currency: "GBP", market_value: "0", net_flow: "0" };
    await db
      .insertInto("portfolio_nav_daily")
      .values([
        { ...nav, date: PREVIOUS_SESSION_DATE, cash: "1000000", nav: "1000000", twr_index: "1" },
        { ...nav, date: SESSION_DATE, cash: "1050000", nav: "1050000", twr_index: "1.05" },
      ])
      .execute();
    const response = await call("GET", `/performance?range=all&accountId=${account.accountId}`, { cookie: account.cookie });
    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json() as { international?: unknown; series: Array<{ benchmark: number }>; metrics: { twr: number } };
    expect(body).toMatchObject({
      currency: "GBP",
      season: {
        market: "lse", currency: "GBP", benchmarkSymbol: LSE_INDEX, navMinor: 1_050_000, dailyPnlMinor: 50_000,
        cashMinor: SEASON_GBP, positionsMinor: (LSE_QTY * LSE_PRICE) / PENCE_DIVISOR,
      },
    });
    expect(body.international).toBeUndefined();
    expect(body.metrics.twr).toBeCloseTo(FIVE_PERCENT);
    expect(body.series.map((point) => point.benchmark)).toEqual(INDEX_SERIES);
  });

  it("holds yen for a Tokyo season and returns them when the player is disqualified (BR-95)", async () => {
    marketNowMs = TSE_MORNING_MS;
    const account = await openSeasonAccount("season-tse", { market: "tse", initialCash: SEASON_JPY });
    const placed = await placeBuy(account, { id: "s-tse", symbol: TSE_SYM, quantity: TSE_LOT, limitPrice: TSE_PRICE });
    expect(placed.statusCode).toBe(HTTP.created);
    expect(await walletHeld(account, "JPY")).toBe(TSE_HOLD);

    const { accountId, seasonId, userId } = account;
    await db.insertInto("season_entries").values({ season_id: seasonId, user_id: userId, account_id: accountId }).execute();
    await disqualifySeasonEntry(db, { seasonId, userId, reason: "test", now: new Date(marketNowMs) });
    expect((await call("GET", `/accounts/${accountId}`, { cookie: account.cookie })).json()).toMatchObject({
      status: "frozen",
      wallets: [{ currency: "JPY", available: SEASON_JPY, held: 0 }],
    });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});
