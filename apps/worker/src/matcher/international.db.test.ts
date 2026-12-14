import { randomUUID } from "node:crypto";

import { MARKET_TIME_ZONE } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import {
  internationalPolicy,
  marketFillPrice,
  orderRequestFingerprint,
  SYSTEM_ACCOUNT_ID,
  tradingDateOf,
  usBuyFee,
  usSecFee,
  usSellFee,
} from "@gemtrade/trading-core";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  listPendingLots,
  loadRuleSet,
  loadTradableInstrument,
  lockAccount,
  openInternationalAccount,
  placeInternationalOrderInTx,
  postJournal,
  readWallets,
  reconcileAccount,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { SettlementTrigger } from "../settlement.js";
import { applyBarFill } from "./apply-bar-fill.js";
import { expireUsOrdersIfClosed } from "./expiry.js";
import { runMatcher } from "./matcher.js";
import {
  placeTestOrder,
  silentLog,
  TEST_DATABASE_URL,
  TEST_VALKEY_DB,
  TEST_VALKEY_URL,
  waitForSubscriber,
  waitUntil,
} from "./test-support.js";

const DOMAIN = "wk-us-intl.example";
const PREFIX = "WKU_";
const REALTIME_SYMBOL = `${PREFIX}AAPL.US`;
const DELAYED_SYMBOL = `${PREFIX}BRK.B.US`;
const LOST_SYMBOL = `${PREFIX}LOST.US`;
const VN_SYMBOL = `${PREFIX}FPT`;
const CALENDAR_SOURCE = "test-wk-us-s15";

const TRADE_DATE = "2026-11-23";
const PLACED_AT = new Date("2026-11-23T14:31:30.000Z");
const BAR_BEFORE_MS = Date.parse("2026-11-23T14:31:00.000Z");
const BAR_ELIGIBLE_1M_MS = Date.parse("2026-11-23T14:32:00.000Z");
const BAR_15M_BEFORE_MS = Date.parse("2026-11-23T14:30:00.000Z");
const BAR_15M_ELIGIBLE_MS = Date.parse("2026-11-23T14:45:00.000Z");

const EARLY_CLOSE_DATE = "2026-11-27";
const EARLY_OPEN_AT = new Date("2026-11-27T14:30:00.000Z");
const EARLY_CLOSE_AT = new Date("2026-11-27T18:00:00.000Z");
const EARLY_CLOSE_AFTER_GRACE = new Date("2026-11-27T18:00:15.000Z");
const BEFORE_EARLY_CLOSE = new Date("2026-11-27T17:59:00.000Z");
const EARLY_PARTIAL_BAR_MS = Date.parse("2026-11-27T17:59:00.000Z");
const VN_DATE_AT_US_EARLY_CLOSE = tradingDateOf(BEFORE_EARLY_CLOSE, MARKET_TIME_ZONE.vn);

const FRI_DATE = "2031-03-07";
const MON_DATE = "2031-03-10";
const FRI_AFTERNOON_UTC = new Date("2031-03-07T19:35:00.000Z");
const SAT_NOON_UTC = new Date("2031-03-08T12:00:00.000Z");
const FRI_NEXT_BAR_MS = Date.parse("2031-03-07T19:36:00.000Z");
const BAR_15M_SECOND_MS = Date.parse("2026-11-23T15:00:00.000Z");
const FOUR_ENTRIES = 4;

const PRE_HOLIDAY_DATE = "2031-11-26";
const US_HOLIDAY_DATE = "2031-11-27";
const POST_HOLIDAY_DATE = "2031-11-28";
const PRE_HOLIDAY_PLACED_AT = new Date("2031-11-26T15:00:00.000Z");
const PRE_HOLIDAY_BAR_MS = Date.parse("2031-11-26T15:01:00.000Z");
const US_HOLIDAY_NOON = new Date("2031-11-27T17:00:00.000Z");
const POST_HOLIDAY_OPEN = new Date("2031-11-28T14:30:00.000Z");
const POST_HOLIDAY_BAR_MS = Date.parse("2031-11-28T14:31:00.000Z");

const INITIAL_USD_CENTS = 10_000_000;
const AAPL_LIMIT = 20_000;
const AAPL_TOUCH_LOW = 19_900;
const AAPL_HIGH = 20_200;
const AAPL_CLOSE = 20_050;
const AAPL_SELL_LIMIT = 21_000;
const BRK_LIMIT = 45_000;
const BRK_TOUCH_LOW = 44_000;
const BRK_HIGH = 45_500;
const BRK_CLOSE = 44_900;
const REALTIME_ORDER_QTY = 400;
const REALTIME_BAR_VOLUME = 100;
const EXPECTED_IEX_CAP_QTY = 310;
const DELAYED_ORDER_QTY = 50;
const DELAYED_BAR_VOLUME = 200;
const EXPECTED_SIP_CAP_QTY = 20;
const MKT_PARTIAL_BAR_VOLUME = 300;
const EXPECTED_MKT_PARTIAL_FIRST_QTY = 30;
const EXPECTED_MKT_PARTIAL_SECOND_QTY = 20;
const BRK_SECOND_OPEN = 44_000;
const GAP_UP_OPEN = 22_000;
const GAP_UP_LOW = 21_900;
const GAP_UP_HIGH = 22_200;
const GAP_UP_CLOSE = 22_100;
const SMALL_QTY = 10;
const HIGH_VOLUME = 10_000;
const VN_REF = 45_000;
const VN_CEIL = 48_150;
const VN_FLOOR = 41_850;
const VN_QTY = 100;
const MATCHER_BLOCK_MS = 50;
const EXPIRY_POLL_MS = 50;
const GRACE_WINDOW_MS = 15_000;
const TWO_ENTRIES = 2;
const THREE_ENTRIES = 3;
const FIELD_PAIR_STEP = 2;
const FRESH_AS_OF = "2026-11-23T14:30:00Z";
const KEY_PREFIX = "test:wk-us:";
const US_STATUS_KEY = "market:us:status";
const US_LAST_OK_KEY = "market:us:last_ok";

const CLOSE_AT = new Date("2026-11-23T21:00:00.000Z");
const PLACED_15_20_ET = new Date("2026-11-23T20:20:00.000Z");
const BAR_15_30_ET_MS = Date.parse("2026-11-23T20:30:00.000Z");
const BAR_15_45_ET_MS = Date.parse("2026-11-23T20:45:00.000Z");
const AT_16_16_ET = new Date("2026-11-23T21:16:00.000Z");
const CLOSE_PLUS_30M_GRACE = new Date("2026-11-23T21:30:15.000Z");
const EARLY_LAST_BAR_MS = Date.parse("2026-11-27T17:45:00.000Z");
const EARLY_AT_13_16_ET = new Date("2026-11-27T18:16:00.000Z");
const EARLY_CLOSE_PLUS_30M_GRACE = new Date("2026-11-27T18:30:15.000Z");
const EARLY_POST_CLOSE_OK = "2026-11-27T18:01:00Z";
const PLACED_09_59_30_ET = new Date("2026-11-23T14:59:30.000Z");
const BAR_10_00_ET_MS = Date.parse("2026-11-23T15:00:00.000Z");
const BAR_10_01_ET_MS = Date.parse("2026-11-23T15:01:00.000Z");
const BAR_10_02_ET_MS = Date.parse("2026-11-23T15:02:00.000Z");
const BAR_10_15_ET_MS = Date.parse("2026-11-23T15:15:00.000Z");
const FIFTEEN_MINUTES_MS = 900_000;
const THIN_1M_VOLUME = 10;
const EXPECTED_THIN_IEX_CAP_QTY = 31;
const GAP_PLACED_AT = new Date("2026-11-27T17:50:00.000Z");
const GAP_BAR_1_MS = Date.parse("2026-11-27T17:51:00.000Z");
const GAP_BAR_2_MS = Date.parse("2026-11-27T17:51:10.000Z");
const GAP_BAR_3_MS = Date.parse("2026-11-27T17:51:20.000Z");
const GAP_BAR_NORMAL_MS = Date.parse("2026-11-27T17:51:30.000Z");

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);
const createdStreams: string[] = [];

type SavedCalendarRow = {
  readonly market: string;
  readonly date: string;
  readonly is_trading_day: boolean;
  readonly opens_at: Date | null;
  readonly closes_at: Date | null;
  readonly source: string;
};

const savedCalendarRows: SavedCalendarRow[] = [];
const SEEDED_CALENDAR_KEYS: readonly { readonly market: string; readonly date: string }[] = [
  { market: "us", date: TRADE_DATE },
  { market: "us", date: EARLY_CLOSE_DATE },
  { market: "us", date: FRI_DATE },
  { market: "us", date: MON_DATE },
  { market: "vn", date: MON_DATE },
  { market: "us", date: PRE_HOLIDAY_DATE },
  { market: "us", date: US_HOLIDAY_DATE },
  { market: "us", date: POST_HOLIDAY_DATE },
];

async function upsertCalendarRow(row: SavedCalendarRow): Promise<void> {
  await db
    .insertInto("trading_calendar")
    .values(row)
    .onConflict((oc) =>
      oc.columns(["market", "date"]).doUpdateSet({
        is_trading_day: row.is_trading_day,
        opens_at: row.opens_at,
        closes_at: row.closes_at,
        source: row.source,
      }),
    )
    .execute();
}

async function seedCalendarRows(): Promise<void> {
  for (const key of SEEDED_CALENDAR_KEYS) {
    const existing = await db
      .selectFrom("trading_calendar")
      .select(["market", "date", "is_trading_day", "opens_at", "closes_at", "source"])
      .where("market", "=", key.market)
      .where("date", "=", key.date)
      .executeTakeFirst();
    if (existing !== undefined) savedCalendarRows.push(existing);
  }
  const rows: readonly SavedCalendarRow[] = [
    { market: "us", date: TRADE_DATE, is_trading_day: true, opens_at: new Date("2026-11-23T14:30:00.000Z"), closes_at: CLOSE_AT, source: CALENDAR_SOURCE },
    { market: "us", date: EARLY_CLOSE_DATE, is_trading_day: true, opens_at: EARLY_OPEN_AT, closes_at: EARLY_CLOSE_AT, source: CALENDAR_SOURCE },
    { market: "us", date: FRI_DATE, is_trading_day: true, opens_at: new Date("2031-03-07T14:30:00.000Z"), closes_at: new Date("2031-03-07T21:00:00.000Z"), source: CALENDAR_SOURCE },
    { market: "us", date: MON_DATE, is_trading_day: true, opens_at: new Date("2031-03-10T13:30:00.000Z"), closes_at: new Date("2031-03-10T20:00:00.000Z"), source: CALENDAR_SOURCE },
    { market: "vn", date: MON_DATE, is_trading_day: false, opens_at: null, closes_at: null, source: CALENDAR_SOURCE },
    { market: "us", date: PRE_HOLIDAY_DATE, is_trading_day: true, opens_at: new Date("2031-11-26T14:30:00.000Z"), closes_at: new Date("2031-11-26T21:00:00.000Z"), source: CALENDAR_SOURCE },
    { market: "us", date: US_HOLIDAY_DATE, is_trading_day: false, opens_at: null, closes_at: null, source: CALENDAR_SOURCE },
    { market: "us", date: POST_HOLIDAY_DATE, is_trading_day: true, opens_at: POST_HOLIDAY_OPEN, closes_at: new Date("2031-11-28T18:00:00.000Z"), source: CALENDAR_SOURCE },
  ];
  for (const row of rows) await upsertCalendarRow(row);
}

async function restoreCalendarRows(): Promise<void> {
  const savedByKey = new Map(savedCalendarRows.map((row) => [`${row.market}|${row.date}`, row]));
  for (const key of SEEDED_CALENDAR_KEYS) {
    const previous = savedByKey.get(`${key.market}|${key.date}`);
    if (previous === undefined) {
      await db.deleteFrom("trading_calendar").where("market", "=", key.market).where("date", "=", key.date).execute();
    } else {
      await upsertCalendarRow(previous);
    }
  }
}

async function cleanupTestSymbols(): Promise<void> {
  await db.deleteFrom("instrument_groups").where("symbol", "in", [REALTIME_SYMBOL, DELAYED_SYMBOL, LOST_SYMBOL]).execute();
  await db.deleteFrom("latest_prices").where("symbol", "in", [REALTIME_SYMBOL, DELAYED_SYMBOL, LOST_SYMBOL]).execute();
  await deleteTestInstruments(db, PREFIX);
}

async function placeUsOrder(
  database: Kysely<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly side: "buy" | "sell";
    readonly type: "LO" | "MKT";
    readonly quantity: number;
    readonly limitPrice: number | null;
    readonly refPrice?: number;
    readonly placedAt: Date;
  },
) {
  const tradingDate = tradingDateOf(input.placedAt, MARKET_TIME_ZONE.us);
  const instrument = (await loadTradableInstrument(database, input.symbol))!;
  const rules = await loadRuleSet(database, tradingDate);
  const clientOrderId = `us-${randomUUID().slice(0, SMALL_QTY)}`;
  const fingerprint = orderRequestFingerprint({
    symbol: input.symbol,
    side: input.side,
    type: input.type,
    quantity: input.quantity,
    limitPrice: input.limitPrice,
  });
  return database.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, input.accountId);
    return placeInternationalOrderInTx(trx, {
      account,
      draft: { clientOrderId, side: input.side, type: input.type, quantity: input.quantity, limitPrice: input.limitPrice },
      context: { instrument, phase: "CONT", limits: { ref: input.refPrice ?? input.limitPrice ?? AAPL_LIMIT }, rules, policy: internationalPolicy },
      fingerprint,
      now: input.placedAt,
      tradingDate,
    });
  });
}

async function addStreamBar(
  stream: string,
  symbol: string,
  bar: readonly [number, number, number, number, number, number],
): Promise<void> {
  await redis.xadd(stream, "*", "v", "1", "sym", symbol, "b", JSON.stringify(bar), "closed", "true");
}

async function waitForStreamAck(stream: string, group: string, expectedEntriesRead: number): Promise<void> {
  await waitUntil(async () => {
    const groups = (await redis.xinfo("GROUPS", stream)) as unknown[];
    for (const raw of groups) {
      if (!Array.isArray(raw)) continue;
      let name = "";
      let pending = -1;
      let entriesRead = 0;
      for (let index = 0; index + 1 < raw.length; index += FIELD_PAIR_STEP) {
        if (raw[index] === "name") name = String(raw[index + 1]);
        if (raw[index] === "pending") pending = Number(raw[index + 1]);
        if (raw[index] === "entries-read") entriesRead = Number(raw[index + 1]);
      }
      if (name === group && pending === 0 && entriesRead >= expectedEntriesRead) return true;
    }
    return false;
  }, `stream ${stream} group ${group} to ack ${String(expectedEntriesRead)} entries`);
}

async function startDualStreamMatcher(now: () => Date, usExpiryCheckIntervalMs = EXPIRY_POLL_MS) {
  const stream1m = `${KEY_PREFIX}1m:${randomUUID()}`;
  const group1m = `g1m-${randomUUID()}`;
  const stream15m = `${KEY_PREFIX}15m:${randomUUID()}`;
  const group15m = `g15m-${randomUUID()}`;
  createdStreams.push(stream1m, stream15m);
  await redis.xgroup("CREATE", stream1m, group1m, "0", "MKSTREAM");
  await redis.xgroup("CREATE", stream15m, group15m, "0", "MKSTREAM");
  const tradeOrdersChannel = `${KEY_PREFIX}to:${randomUUID()}`;
  const controller = new AbortController();
  const run = runMatcher(
    {
      db, redis, subscriber: sub, rules: (date) => loadRuleSet(db, date),
      now, marketClockMode: "live", log: silentLog,
      stream: stream1m, group: group1m, stream15m, group15m,
      consumer: "us-test-1", blockMs: MATCHER_BLOCK_MS, graceMs: 0, usExpiryCheckIntervalMs,
      channels: { tradeOrders: tradeOrdersChannel, sysSession: `${KEY_PREFIX}sys:${randomUUID()}` },
    },
    controller.signal,
  );
  await waitForSubscriber(redis, tradeOrdersChannel);
  return {
    stream1m,
    group1m,
    stream15m,
    group15m,
    tradeOrdersChannel,
    stop: async () => { controller.abort(); await run; },
  };
}

async function loadOrderFills(orderId: string) {
  return db
    .selectFrom("fills")
    .select(["bar_ts", "qty", "price", "fee", "tax"])
    .where("order_id", "=", orderId)
    .orderBy("bar_ts", "asc")
    .execute();
}

async function openTestIntlAccount(emailPrefix: string, now: Date): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${emailPrefix}-${randomUUID().slice(0, SMALL_QTY)}@${DOMAIN}`);
  const account = await openInternationalAccount(db, { userId, initialCash: INITIAL_USD_CENTS, now });
  return account.id;
}

async function drainUsdWallet(accountId: string, tradingDate: string, now: Date): Promise<void> {
  const wallets = await readWallets(db, accountId);
  const usdAvailable = wallets.find((wallet) => wallet.currency === "USD")!.available;
  await db.transaction().execute((trx) =>
    postJournal(trx, {
      accountId,
      kind: "corporate_action",
      refType: "account",
      refId: accountId,
      tradingDate,
      occurredAt: now,
      idempotencyKey: `drain-usd:${accountId}`,
      postings: [
        { accountId, bucket: "cash.available", unit: "USD", amount: -usdAvailable, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "USD", amount: usdAvailable, availableOn: null },
      ],
    }),
  );
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await cleanupTestSymbols();
  await seedCalendarRows();
  await db
    .insertInto("instruments")
    .values([
      { symbol: REALTIME_SYMBOL, exchange: "NASDAQ", name: "Test US Apple", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" },
      { symbol: DELAYED_SYMBOL, exchange: "NYSE", name: "Test US Berkshire", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" },
      { symbol: LOST_SYMBOL, exchange: "NASDAQ", name: "Test US Lost", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" },
    ])
    .execute();
  await createTestInstrument(db, { symbol: VN_SYMBOL, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("instrument_groups")
    .values([
      { code: "US_UNIVERSE", symbol: REALTIME_SYMBOL },
      { code: "US_UNIVERSE", symbol: DELAYED_SYMBOL },
      { code: "US_UNIVERSE", symbol: LOST_SYMBOL },
      { code: "US_REALTIME", symbol: REALTIME_SYMBOL },
    ])
    .execute();
  await db
    .insertInto("reference_prices")
    .values({ symbol: VN_SYMBOL, trading_date: VN_DATE_AT_US_EARLY_CLOSE, ref: VN_REF, ceil: VN_CEIL, floor: VN_FLOOR, source: "test" })
    .execute();
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
  await redis.hset(`fresh:${REALTIME_SYMBOL}`, { class: "realtime", asOf: FRESH_AS_OF });
  await redis.hset(`fresh:${DELAYED_SYMBOL}`, { class: "delayed", asOf: FRESH_AS_OF });
  await redis.hset(`fresh:${LOST_SYMBOL}`, { class: "lost", asOf: FRESH_AS_OF });
  await redis.del(US_STATUS_KEY, US_LAST_OK_KEY);
});

afterEach(async () => {
  if (createdStreams.length > 0) {
    await redis.del(...createdStreams);
    createdStreams.length = 0;
  }
  await redis.del(`fresh:${REALTIME_SYMBOL}`, `fresh:${DELAYED_SYMBOL}`, `fresh:${LOST_SYMBOL}`, US_STATUS_KEY, US_LAST_OK_KEY);
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await cleanupTestSymbols();
  await restoreCalendarRows();
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

describe("US matcher: realtime stream & RF8", () => {
  it("realtime symbol skips bar starting before placedAt (RF8) and fills on eligible 1m bar with IEX 31x cap", async () => {
    const accountId = await openTestIntlAccount("rt", PLACED_AT);
    const placed = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: REALTIME_ORDER_QTY, limitPrice: AAPL_LIMIT, placedAt: PLACED_AT,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const matcher = await startDualStreamMatcher(() => PLACED_AT);
    try {
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [BAR_BEFORE_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, REALTIME_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream1m, matcher.group1m, 1);
      expect(await loadOrderFills(placed.order.id)).toEqual([]);

      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [BAR_ELIGIBLE_1M_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, REALTIME_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream1m, matcher.group1m, TWO_ENTRIES);
    } finally {
      await matcher.stop();
    }

    const rules = await loadRuleSet(db, TRADE_DATE);
    const expectedFee = usBuyFee(EXPECTED_IEX_CAP_QTY * AAPL_LIMIT, rules.usFees);
    expect(await loadOrderFills(placed.order.id)).toEqual([
      { bar_ts: new Date(BAR_ELIGIBLE_1M_MS), qty: EXPECTED_IEX_CAP_QTY, price: AAPL_LIMIT, fee: expectedFee, tax: 0 },
    ]);
    const order = await db.selectFrom("orders").select(["status", "filled_qty"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
    expect(order).toEqual({ status: "partially_filled", filled_qty: EXPECTED_IEX_CAP_QTY });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US matcher: delayed stream & fallback", () => {
  it("delayed symbol skips the 15m bar starting before placedAt and fills from the next with SIP 1x cap; MKT fills at open + slippage", async () => {
    const accountId = await openTestIntlAccount("del", PLACED_AT);
    const placedLo = await placeUsOrder(db, {
      accountId, symbol: DELAYED_SYMBOL, side: "buy", type: "LO",
      quantity: DELAYED_ORDER_QTY, limitPrice: BRK_LIMIT, placedAt: PLACED_AT,
    });
    const placedMkt = await placeUsOrder(db, {
      accountId, symbol: DELAYED_SYMBOL, side: "buy", type: "MKT",
      quantity: SMALL_QTY, limitPrice: null, refPrice: BRK_LIMIT, placedAt: PLACED_AT,
    });
    expect(placedLo.ok && placedMkt.ok).toBe(true);
    if (!placedLo.ok || !placedMkt.ok) return;

    const matcher = await startDualStreamMatcher(() => PLACED_AT);
    try {
      await addStreamBar(matcher.stream15m, DELAYED_SYMBOL, [BAR_15M_BEFORE_MS, BRK_LIMIT, BRK_HIGH, BRK_TOUCH_LOW, BRK_CLOSE, DELAYED_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, 1);
      expect(await loadOrderFills(placedLo.order.id)).toEqual([]);

      await addStreamBar(matcher.stream15m, DELAYED_SYMBOL, [BAR_15M_ELIGIBLE_MS, BRK_LIMIT, BRK_HIGH, BRK_TOUCH_LOW, BRK_CLOSE, DELAYED_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, TWO_ENTRIES);
    } finally {
      await matcher.stop();
    }

    const rules = await loadRuleSet(db, TRADE_DATE);
    const loFills = await loadOrderFills(placedLo.order.id);
    expect(loFills[0]?.qty).toBe(EXPECTED_SIP_CAP_QTY);
    expect(loFills[0]?.price).toBe(BRK_LIMIT);
    const mktFills = await loadOrderFills(placedMkt.order.id);
    expect(mktFills[0]?.qty).toBe(SMALL_QTY);
    expect(mktFills[0]?.price).toBe(marketFillPrice("buy", BRK_LIMIT, rules.us));
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US matcher: class switch between the 1m and 15m streams (I4)", () => {
  it("realtime -> delayed: a 15m bar overlapping 1m bars the order already matched is skipped (no double count)", async () => {
    const accountId = await openTestIntlAccount("sw-rd", PLACED_09_59_30_ET);
    const placed = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: REALTIME_ORDER_QTY, limitPrice: AAPL_LIMIT, placedAt: PLACED_09_59_30_ET,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const matcher = await startDualStreamMatcher(() => PLACED_09_59_30_ET);
    try {
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [BAR_10_01_ET_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, THIN_1M_VOLUME]);
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [BAR_10_02_ET_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, THIN_1M_VOLUME]);
      await waitForStreamAck(matcher.stream1m, matcher.group1m, TWO_ENTRIES);
      await redis.hset(`fresh:${REALTIME_SYMBOL}`, { class: "delayed", asOf: FRESH_AS_OF });

      await addStreamBar(matcher.stream15m, REALTIME_SYMBOL, [BAR_10_00_ET_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, DELAYED_BAR_VOLUME]);
      await addStreamBar(matcher.stream15m, REALTIME_SYMBOL, [BAR_10_15_ET_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, DELAYED_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, TWO_ENTRIES);
    } finally {
      await matcher.stop();
    }

    const fills = await loadOrderFills(placed.order.id);
    expect(fills.map((fill) => [fill.bar_ts.getTime(), fill.qty])).toEqual([
      [BAR_10_01_ET_MS, EXPECTED_THIN_IEX_CAP_QTY],
      [BAR_10_02_ET_MS, EXPECTED_THIN_IEX_CAP_QTY],
      [BAR_10_15_ET_MS, EXPECTED_SIP_CAP_QTY],
    ]);
    const order = await db.selectFrom("orders").select("matched_through").where("id", "=", placed.order.id).executeTakeFirstOrThrow();
    expect(order.matched_through).toEqual(new Date(BAR_10_15_ET_MS + FIFTEEN_MINUTES_MS));
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US matcher: class switch delayed -> realtime (I4)", () => {
  it("delayed -> realtime: 1m bars delivered before the class flips are matched, the later 15m bar over them is skipped", async () => {
    await redis.hset(`fresh:${REALTIME_SYMBOL}`, { class: "delayed", asOf: FRESH_AS_OF });
    const accountId = await openTestIntlAccount("sw-dr", PLACED_09_59_30_ET);
    const placed = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: REALTIME_ORDER_QTY, limitPrice: AAPL_LIMIT, placedAt: PLACED_09_59_30_ET,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const matcher = await startDualStreamMatcher(() => PLACED_09_59_30_ET);
    try {
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [BAR_10_00_ET_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, THIN_1M_VOLUME]);
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [BAR_10_01_ET_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, THIN_1M_VOLUME]);
      await waitForStreamAck(matcher.stream1m, matcher.group1m, TWO_ENTRIES);
      await redis.hset(`fresh:${REALTIME_SYMBOL}`, { class: "realtime", asOf: FRESH_AS_OF });
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [BAR_10_02_ET_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, THIN_1M_VOLUME]);
      await waitForStreamAck(matcher.stream1m, matcher.group1m, THREE_ENTRIES);

      await addStreamBar(matcher.stream15m, REALTIME_SYMBOL, [BAR_10_00_ET_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, DELAYED_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, 1);
    } finally {
      await matcher.stop();
    }

    const fills = await loadOrderFills(placed.order.id);
    expect(fills.map((fill) => [fill.bar_ts.getTime(), fill.qty])).toEqual([
      [BAR_10_00_ET_MS, EXPECTED_THIN_IEX_CAP_QTY],
      [BAR_10_01_ET_MS, EXPECTED_THIN_IEX_CAP_QTY],
      [BAR_10_02_ET_MS, EXPECTED_THIN_IEX_CAP_QTY],
    ]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US matcher: RF7 lost symbol & idempotency", () => {
  it("RF7 (worker): fresh:{sym}.class = lost skips matching on both streams and does not expire before close", async () => {
    const accountId = await openTestIntlAccount("lost", PLACED_AT);
    const placed = await placeUsOrder(db, {
      accountId, symbol: LOST_SYMBOL, side: "buy", type: "LO",
      quantity: SMALL_QTY, limitPrice: AAPL_LIMIT, placedAt: PLACED_AT,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const matcher = await startDualStreamMatcher(() => PLACED_AT);
    try {
      await addStreamBar(matcher.stream1m, LOST_SYMBOL, [BAR_ELIGIBLE_1M_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, HIGH_VOLUME]);
      await addStreamBar(matcher.stream15m, LOST_SYMBOL, [BAR_15M_ELIGIBLE_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, HIGH_VOLUME]);
      await waitForStreamAck(matcher.stream1m, matcher.group1m, 1);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, 1);
    } finally {
      await matcher.stop();
    }

    const order = await db.selectFrom("orders").select(["status", "filled_qty"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
    expect(order).toEqual({ status: "open", filled_qty: 0 });
    expect(await loadOrderFills(placed.order.id)).toEqual([]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("replaying the same US bar twice produces exactly one fill (idempotency)", async () => {
    const accountId = await openTestIntlAccount("idem", PLACED_AT);
    const placed = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: REALTIME_ORDER_QTY, limitPrice: AAPL_LIMIT, placedAt: PLACED_AT,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const deps = {
      db, redis, rules: (date: string) => loadRuleSet(db, date),
      now: () => PLACED_AT, log: silentLog, channels: { tradeOrders: "test:idem" },
    };
    const bar = { startMs: BAR_ELIGIBLE_1M_MS, open: AAPL_LIMIT, high: AAPL_HIGH, low: AAPL_TOUCH_LOW, close: AAPL_CLOSE, volume: REALTIME_BAR_VOLUME };
    expect(await applyBarFill(deps, { orderId: placed.order.id, bar, feed: "iex" })).toBe("filled");
    expect(await applyBarFill(deps, { orderId: placed.order.id, bar, feed: "iex" })).toBe("duplicate");
    expect(await loadOrderFills(placed.order.id)).toHaveLength(1);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

async function placePartiallyFilledEarlyOrder(accountId: string): Promise<string> {
  const placed = await placeUsOrder(db, {
    accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
    quantity: REALTIME_ORDER_QTY, limitPrice: AAPL_LIMIT, placedAt: BEFORE_EARLY_CLOSE,
  });
  expect(placed.ok).toBe(true);
  if (!placed.ok) throw new Error("expected partial order placement to succeed");
  const fillResult = await applyBarFill(
    { db, redis, rules: (date) => loadRuleSet(db, date), now: () => BEFORE_EARLY_CLOSE, log: silentLog, channels: { tradeOrders: "test:part" } },
    { orderId: placed.order.id, bar: { startMs: EARLY_PARTIAL_BAR_MS, open: AAPL_LIMIT, high: AAPL_HIGH, low: AAPL_TOUCH_LOW, close: AAPL_CLOSE, volume: REALTIME_BAR_VOLUME }, feed: "iex" },
  );
  expect(fillResult).toBe("filled");
  return placed.order.id;
}

async function orderStatus(orderId: string): Promise<string> {
  return (await db.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow()).status;
}

async function placeEarlyCloseOrders() {
  const intlAccountId = await openTestIntlAccount("exp-us", BEFORE_EARLY_CLOSE);
  const vnUserId = await createVerifiedTestUser(db, `exp-vn-${randomUUID().slice(0, SMALL_QTY)}@${DOMAIN}`);
  const vnAccountId = (await ensureBaseAccount(db, { userId: vnUserId, now: BEFORE_EARLY_CLOSE })).id;
  const placeLo = (symbol: string, limitPrice: number) =>
    placeUsOrder(db, { accountId: intlAccountId, symbol, side: "buy", type: "LO", quantity: SMALL_QTY, limitPrice, placedAt: BEFORE_EARLY_CLOSE });
  const placed = [await placeLo(REALTIME_SYMBOL, AAPL_LIMIT), await placeLo(DELAYED_SYMBOL, BRK_LIMIT), await placeLo(LOST_SYMBOL, AAPL_LIMIT)];
  const [usRealtime, usDelayed, usLost] = placed.map((result) => {
    if (!result.ok) throw new Error(`expected early-close order placement to succeed, got ${result.code}`);
    return result.order.id;
  });
  const partialOrderId = await placePartiallyFilledEarlyOrder(intlAccountId);
  const vnOrderId = await placeTestOrder(db, {
    accountId: vnAccountId, symbol: VN_SYMBOL, side: "buy", type: "LO", quantity: VN_QTY, limitPrice: VN_REF,
    placedAt: BEFORE_EARLY_CLOSE, tradingDate: VN_DATE_AT_US_EARLY_CLOSE, rules: await loadRuleSet(db, VN_DATE_AT_US_EARLY_CLOSE),
  });
  return { intlAccountId, usRealtime: usRealtime!, usDelayed: usDelayed!, usLost: usLost!, partialOrderId, vnOrderId };
}

describe("US close expiry on the early-close day 2026-11-27 (C1, R14)", () => {
  it("expires realtime orders at the close, a delayed order after its last bar, and the rest at close + 30 min; VN stays open", async () => {
    await redis.set(US_LAST_OK_KEY, EARLY_POST_CLOSE_OK);
    const { intlAccountId, usRealtime, usDelayed, usLost, partialOrderId, vnOrderId } = await placeEarlyCloseOrders();

    let currentNow = BEFORE_EARLY_CLOSE;
    const matcher = await startDualStreamMatcher(() => currentNow, EXPIRY_POLL_MS);
    try {
      const checkDeps = {
        db, redis, rules: (date: string) => loadRuleSet(db, date),
        now: () => currentNow, log: silentLog, channels: { tradeOrders: matcher.tradeOrdersChannel },
      };
      expect(await expireUsOrdersIfClosed(checkDeps)).toEqual({ stage: "before_close", expired: 0 });
      expect(await expireUsOrdersIfClosed(checkDeps, { now: EARLY_CLOSE_AT, graceMs: GRACE_WINDOW_MS })).toEqual({
        stage: "before_close",
        expired: 0,
      });

      currentNow = EARLY_CLOSE_AFTER_GRACE;
      await waitUntil(async () => {
        const rows = await db.selectFrom("orders").select("status").where("id", "in", [usRealtime, partialOrderId]).execute();
        return rows.length === TWO_ENTRIES && rows.every((row) => row.status === "expired");
      }, "realtime and partially_filled US orders to expire at the early close");
      expect(await orderStatus(usDelayed)).toBe("open");
      expect(await orderStatus(usLost)).toBe("open");

      currentNow = EARLY_AT_13_16_ET;
      await addStreamBar(matcher.stream15m, DELAYED_SYMBOL, [EARLY_LAST_BAR_MS, BRK_HIGH, BRK_HIGH, BRK_HIGH, BRK_HIGH, DELAYED_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, 1);
      expect(await orderStatus(usDelayed)).toBe("expired");
      expect(await orderStatus(usLost)).toBe("open");

      currentNow = EARLY_CLOSE_PLUS_30M_GRACE;
      await waitUntil(async () => (await orderStatus(usLost)) === "expired", "lost-symbol order to expire at close + 30 min");
    } finally {
      await matcher.stop();
    }

    expect(await orderStatus(vnOrderId)).toBe("open");
    const rules = await loadRuleSet(db, EARLY_CLOSE_DATE);
    const partialSpent = EXPECTED_IEX_CAP_QTY * AAPL_LIMIT + usBuyFee(EXPECTED_IEX_CAP_QTY * AAPL_LIMIT, rules.usFees);
    const usdWallet = (await readWallets(db, intlAccountId)).find((wallet) => wallet.currency === "USD");
    expect(usdWallet).toEqual({ currency: "USD", available: INITIAL_USD_CENTS - partialSpent, held: 0 });
    expect(await reconcileAccount(db, intlAccountId)).toEqual([]);
  });
});

describe("US delayed orders see the session's last two bars (C1, BR-182, BR-187)", () => {
  it("fills an LO placed at 15:20 ET from the 15:30 bar delivered at 16:16 ET and expires the rest after the 15:45 bar", async () => {
    await redis.set(US_LAST_OK_KEY, AT_16_16_ET.toISOString());
    const accountId = await openTestIntlAccount("late", PLACED_15_20_ET);
    const placed = await placeUsOrder(db, {
      accountId, symbol: DELAYED_SYMBOL, side: "buy", type: "LO",
      quantity: DELAYED_ORDER_QTY, limitPrice: BRK_LIMIT, placedAt: PLACED_15_20_ET,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const matcher = await startDualStreamMatcher(() => AT_16_16_ET, EXPIRY_POLL_MS);
    try {
      await addStreamBar(matcher.stream15m, DELAYED_SYMBOL, [BAR_15_30_ET_MS, BRK_LIMIT, BRK_HIGH, BRK_TOUCH_LOW, BRK_CLOSE, DELAYED_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, 1);
      expect(await orderStatus(placed.order.id)).toBe("partially_filled");

      await addStreamBar(matcher.stream15m, DELAYED_SYMBOL, [BAR_15_45_ET_MS, BRK_HIGH, BRK_HIGH, BRK_HIGH, BRK_HIGH, DELAYED_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, TWO_ENTRIES);
    } finally {
      await matcher.stop();
    }

    expect((await loadOrderFills(placed.order.id)).map((fill) => [fill.bar_ts.getTime(), fill.qty])).toEqual([
      [BAR_15_30_ET_MS, EXPECTED_SIP_CAP_QTY],
    ]);
    expect(await orderStatus(placed.order.id)).toBe("expired");
    const usdWallet = (await readWallets(db, accountId)).find((wallet) => wallet.currency === "USD");
    expect(usdWallet?.held).toBe(0);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US delayed orders in a degraded session (C1, BR-176, I3)", () => {
  it("keeps a delayed order past close + 30 min while the session is degraded (dead producer, stale last_ok), then back-fill fills and expires it", async () => {
    await redis.set(US_STATUS_KEY, "open");
    await redis.set(US_LAST_OK_KEY, PLACED_15_20_ET.toISOString());
    const accountId = await openTestIntlAccount("degr", PLACED_15_20_ET);
    const placed = await placeUsOrder(db, {
      accountId, symbol: DELAYED_SYMBOL, side: "buy", type: "LO",
      quantity: DELAYED_ORDER_QTY, limitPrice: BRK_LIMIT, placedAt: PLACED_15_20_ET,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const deps = {
      db, redis, rules: (date: string) => loadRuleSet(db, date),
      now: () => CLOSE_PLUS_30M_GRACE, log: silentLog, channels: { tradeOrders: "test:degr" },
    };
    expect(await expireUsOrdersIfClosed(deps, { graceMs: GRACE_WINDOW_MS })).toEqual({ stage: "deferred_degraded", expired: 0 });

    const matcher = await startDualStreamMatcher(() => CLOSE_PLUS_30M_GRACE, EXPIRY_POLL_MS);
    try {
      await addStreamBar(matcher.stream15m, DELAYED_SYMBOL, [BAR_15_30_ET_MS, BRK_LIMIT, BRK_HIGH, BRK_TOUCH_LOW, BRK_CLOSE, DELAYED_BAR_VOLUME]);
      await addStreamBar(matcher.stream15m, DELAYED_SYMBOL, [BAR_15_45_ET_MS, BRK_HIGH, BRK_HIGH, BRK_HIGH, BRK_HIGH, DELAYED_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, TWO_ENTRIES);
    } finally {
      await matcher.stop();
    }

    expect((await loadOrderFills(placed.order.id)).map((fill) => fill.qty)).toEqual([EXPECTED_SIP_CAP_QTY]);
    expect(await orderStatus(placed.order.id)).toBe("expired");
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

const PLACED_15_10_ET = new Date("2026-11-23T20:10:00.000Z");
const CLOSE_PLUS_60M = new Date("2026-11-23T22:00:00.000Z");
const AFTER_HOURS_BAR_MS = CLOSE_PLUS_60M.getTime();

describe("US bars outside the regular session never match (C-F2, B2, R17)", () => {
  it("keeps an LO open through a degraded close when a 1m bar at close + 60 min touches its limit", async () => {
    await redis.set(US_STATUS_KEY, "degraded");
    await redis.set(US_LAST_OK_KEY, PLACED_15_10_ET.toISOString());
    const accountId = await openTestIntlAccount("ah", PLACED_15_10_ET);
    const placed = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: SMALL_QTY, limitPrice: AAPL_LIMIT, placedAt: PLACED_15_10_ET,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const matcher = await startDualStreamMatcher(() => CLOSE_PLUS_60M, EXPIRY_POLL_MS);
    try {
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [AFTER_HOURS_BAR_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, HIGH_VOLUME]);
      await waitForStreamAck(matcher.stream1m, matcher.group1m, 1);
    } finally {
      await matcher.stop();
    }

    expect(await loadOrderFills(placed.order.id)).toEqual([]);
    const order = await db.selectFrom("orders").select(["status", "filled_qty"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
    expect(order).toEqual({ status: "open", filled_qty: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US periodic stale-order expiry across midnight ET / weekend", () => {
  it("expires a Friday US order when the live clock rolls into Saturday (session = null)", async () => {
    const accountId = await openTestIntlAccount("wknd", FRI_AFTERNOON_UTC);
    const placed = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: SMALL_QTY, limitPrice: AAPL_LIMIT, placedAt: FRI_AFTERNOON_UTC,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    let currentNow = FRI_AFTERNOON_UTC;
    const matcher = await startDualStreamMatcher(() => currentNow, EXPIRY_POLL_MS);
    try {
      currentNow = SAT_NOON_UTC;
      await waitUntil(async () => {
        const row = await db.selectFrom("orders").select("status").where("id", "=", placed.order.id).executeTakeFirstOrThrow();
        return row.status === "expired";
      }, "Friday US order to expire on Saturday rollover");
    } finally {
      await matcher.stop();
    }

    const usdWallet = (await readWallets(db, accountId)).find((wallet) => wallet.currency === "USD");
    expect(usdWallet).toEqual({ currency: "USD", available: INITIAL_USD_CENTS, held: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US MKT buy partial-fill hold refund & FillAboveHoldPriceError isolation", () => {
  it("refunds excess USD hold across multi-bar partial-fill to final-fill on a US MKT buy", async () => {
    const accountId = await openTestIntlAccount("mkt-ref", PLACED_AT);
    const placed = await placeUsOrder(db, {
      accountId, symbol: DELAYED_SYMBOL, side: "buy", type: "MKT",
      quantity: DELAYED_ORDER_QTY, limitPrice: null, refPrice: BRK_LIMIT, placedAt: PLACED_AT,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const matcher = await startDualStreamMatcher(() => PLACED_AT);
    try {
      await addStreamBar(matcher.stream15m, DELAYED_SYMBOL, [BAR_15M_ELIGIBLE_MS, BRK_LIMIT, BRK_HIGH, BRK_TOUCH_LOW, BRK_CLOSE, MKT_PARTIAL_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, 1);
      const midOrder = await db.selectFrom("orders").select(["status", "filled_qty", "held_cash_remaining"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
      expect(midOrder.status).toBe("partially_filled");
      expect(midOrder.filled_qty).toBe(EXPECTED_MKT_PARTIAL_FIRST_QTY);
      expect(midOrder.held_cash_remaining).toBeGreaterThan(0);

      await addStreamBar(matcher.stream15m, DELAYED_SYMBOL, [BAR_15M_SECOND_MS, BRK_SECOND_OPEN, BRK_HIGH, BRK_SECOND_OPEN, BRK_CLOSE, MKT_PARTIAL_BAR_VOLUME]);
      await waitForStreamAck(matcher.stream15m, matcher.group15m, TWO_ENTRIES);
    } finally {
      await matcher.stop();
    }

    const rules = await loadRuleSet(db, TRADE_DATE);
    const firstPrice = marketFillPrice("buy", BRK_LIMIT, rules.us);
    const secondPrice = marketFillPrice("buy", BRK_SECOND_OPEN, rules.us);
    const firstCost = EXPECTED_MKT_PARTIAL_FIRST_QTY * firstPrice;
    const secondCost = EXPECTED_MKT_PARTIAL_SECOND_QTY * secondPrice;
    const totalSpent = firstCost + usBuyFee(firstCost, rules.usFees) + secondCost + usBuyFee(secondCost, rules.usFees);
    const finalOrder = await db.selectFrom("orders").select(["status", "filled_qty", "held_cash_remaining"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
    expect(finalOrder).toEqual({ status: "filled", filled_qty: DELAYED_ORDER_QTY, held_cash_remaining: 0 });
    const usdWallet = (await readWallets(db, accountId)).find((wallet) => wallet.currency === "USD");
    expect(usdWallet).toEqual({ currency: "USD", available: INITIAL_USD_CENTS - totalSpent, held: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US MKT buy FillAboveHoldPriceError isolation", () => {
  it("quarantines a US MKT buy gap-up exceeding mktHoldBps without crashing, fills sibling order, and releases hold at close", async () => {
    const accountId = await openTestIntlAccount("gap", GAP_PLACED_AT);
    const gapMkt = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "MKT",
      quantity: SMALL_QTY, limitPrice: null, refPrice: AAPL_LIMIT, placedAt: GAP_PLACED_AT,
    });
    const siblingLo = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: SMALL_QTY, limitPrice: GAP_UP_OPEN, placedAt: GAP_PLACED_AT,
    });
    expect(gapMkt.ok && siblingLo.ok).toBe(true);
    if (!gapMkt.ok || !siblingLo.ok) return;

    const matcher = await startDualStreamMatcher(() => GAP_PLACED_AT);
    try {
      // Three consecutive gap-up bars exceed MAX_ORDER_FILL_ATTEMPTS (3) and quarantine gapMkt;
      // siblingLo fills on bar 1, and bar 4 (back at normal price) is skipped because gapMkt is quarantined.
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [GAP_BAR_1_MS, GAP_UP_OPEN, GAP_UP_HIGH, GAP_UP_LOW, GAP_UP_CLOSE, HIGH_VOLUME]);
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [GAP_BAR_2_MS, GAP_UP_OPEN, GAP_UP_HIGH, GAP_UP_LOW, GAP_UP_CLOSE, HIGH_VOLUME]);
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [GAP_BAR_3_MS, GAP_UP_OPEN, GAP_UP_HIGH, GAP_UP_LOW, GAP_UP_CLOSE, HIGH_VOLUME]);
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [GAP_BAR_NORMAL_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, HIGH_VOLUME]);
      await waitForStreamAck(matcher.stream1m, matcher.group1m, FOUR_ENTRIES);
    } finally {
      await matcher.stop();
    }

    expect(await loadOrderFills(gapMkt.order.id)).toEqual([]);
    expect(await loadOrderFills(siblingLo.order.id)).toHaveLength(1);
    await redis.set(US_LAST_OK_KEY, EARLY_POST_CLOSE_OK);
    const closed = await expireUsOrdersIfClosed({
      db, redis, rules: (date) => loadRuleSet(db, date),
      now: () => EARLY_CLOSE_AT, log: silentLog, channels: { tradeOrders: "test:gap-exp" },
    });
    expect(closed).toEqual({ stage: "realtime_only", expired: 1 });
    const mktAfterClose = await db.selectFrom("orders").select(["status", "held_cash_remaining"]).where("id", "=", gapMkt.order.id).executeTakeFirstOrThrow();
    expect(mktAfterClose).toEqual({ status: "expired", held_cash_remaining: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US T+1 settlement by US calendar (RF14)", () => {
  it("Friday US buy settles Monday by US calendar (ignoring VN Monday holiday) and does not settle prematurely on Friday afternoon UTC", async () => {
    const accountId = await openTestIntlAccount("fri", FRI_AFTERNOON_UTC);
    const placed = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: SMALL_QTY, limitPrice: AAPL_LIMIT, placedAt: FRI_AFTERNOON_UTC,
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;

    const matcher = await startDualStreamMatcher(() => FRI_AFTERNOON_UTC);
    try {
      await addStreamBar(matcher.stream1m, REALTIME_SYMBOL, [FRI_NEXT_BAR_MS, AAPL_LIMIT, AAPL_HIGH, AAPL_TOUCH_LOW, AAPL_CLOSE, HIGH_VOLUME]);
      await waitForStreamAck(matcher.stream1m, matcher.group1m, 1);
    } finally {
      await matcher.stop();
    }

    expect(await listPendingLots(db, accountId)).toEqual([
      { symbol: REALTIME_SYMBOL, availableOn: MON_DATE, quantity: SMALL_QTY },
    ]);
    const vnTrigger = new SettlementTrigger({ db, log: silentLog, market: "vn" });
    await vnTrigger.onMarketTime(new Date("2031-03-10T02:00:00.000Z"));
    const pos = await db
      .selectFrom("positions")
      .select(["qty_available", "qty_pending"])
      .where("account_id", "=", accountId)
      .where("symbol", "=", REALTIME_SYMBOL)
      .executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_available: 0, qty_pending: SMALL_QTY });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US T+1 holiday skip & immediate sell proceeds (RF14)", () => {
  it("pre-holiday US buy skips US holiday, rejects early sell, settles next US session, and makes sell proceeds immediately spendable", async () => {
    const accountId = await openTestIntlAccount("hol", PRE_HOLIDAY_PLACED_AT);
    const buyResult = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: SMALL_QTY, limitPrice: AAPL_LIMIT, placedAt: PRE_HOLIDAY_PLACED_AT,
    });
    expect(buyResult.ok).toBe(true);
    if (!buyResult.ok) return;

    const deps = {
      db, redis, rules: (date: string) => loadRuleSet(db, date),
      now: () => PRE_HOLIDAY_PLACED_AT, log: silentLog, channels: { tradeOrders: "test:rf14" },
    };
    const buyBar = { startMs: PRE_HOLIDAY_BAR_MS, open: AAPL_LIMIT, high: AAPL_HIGH, low: AAPL_TOUCH_LOW, close: AAPL_CLOSE, volume: HIGH_VOLUME };
    expect(await applyBarFill(deps, { orderId: buyResult.order.id, bar: buyBar, feed: "iex" })).toBe("filled");
    expect(await listPendingLots(db, accountId)).toEqual([
      { symbol: REALTIME_SYMBOL, availableOn: POST_HOLIDAY_DATE, quantity: SMALL_QTY },
    ]);

    const usTrigger = new SettlementTrigger({ db, log: silentLog, market: "us" });
    await usTrigger.onMarketTime(US_HOLIDAY_NOON);
    const earlySell = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "sell", type: "LO",
      quantity: SMALL_QTY, limitPrice: AAPL_SELL_LIMIT, placedAt: US_HOLIDAY_NOON,
    });
    expect(earlySell.ok).toBe(false);
    if (!earlySell.ok) expect(earlySell.code).toBe("ORDER_POSITION_INSUFFICIENT");

    await usTrigger.onMarketTime(POST_HOLIDAY_OPEN);
    await drainUsdWallet(accountId, POST_HOLIDAY_DATE, POST_HOLIDAY_OPEN);
    const sellResult = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "sell", type: "LO",
      quantity: SMALL_QTY, limitPrice: AAPL_SELL_LIMIT, placedAt: POST_HOLIDAY_OPEN,
    });
    expect(sellResult.ok).toBe(true);
    if (!sellResult.ok) return;

    const sellBar = { startMs: POST_HOLIDAY_BAR_MS, open: AAPL_SELL_LIMIT, high: AAPL_SELL_LIMIT, low: AAPL_LIMIT, close: AAPL_SELL_LIMIT, volume: HIGH_VOLUME };
    expect(await applyBarFill({ ...deps, now: () => POST_HOLIDAY_OPEN }, { orderId: sellResult.order.id, bar: sellBar, feed: "iex" })).toBe("filled");

    const rules = await loadRuleSet(db, POST_HOLIDAY_DATE);
    const sellNotional = SMALL_QTY * AAPL_SELL_LIMIT;
    const expectedProceeds = sellNotional - usSellFee(sellNotional, rules.usFees) - usSecFee(sellNotional, rules.usFees);
    const usdWallet = (await readWallets(db, accountId)).find((wallet) => wallet.currency === "USD");
    expect(usdWallet).toEqual({ currency: "USD", available: expectedProceeds, held: 0 });

    const immediateRebuy = await placeUsOrder(db, {
      accountId, symbol: REALTIME_SYMBOL, side: "buy", type: "LO",
      quantity: SMALL_QTY, limitPrice: AAPL_LIMIT, placedAt: new Date(POST_HOLIDAY_BAR_MS),
    });
    expect(immediateRebuy.ok).toBe(true);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});
