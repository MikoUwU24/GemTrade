import { randomUUID } from "node:crypto";

import type { InternationalMarket, WalletCurrency } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { intlMarketPolicyFor, type IntlMarketLimits, orderRequestFingerprint, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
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
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { SettlementTrigger } from "../settlement.js";
import { applyBarFill } from "./apply-bar-fill.js";
import { expireUsOrdersIfClosed } from "./expiry.js";
import { runMatcher } from "./matcher.js";
import { silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL, waitForSubscriber, waitUntil } from "./test-support.js";

const DOMAIN = "wk-eu-jp.example";
const PREFIX = "WEJ";
const TSE_SYM = `${PREFIX}D.T`;
const LSE_SYM = `${PREFIX}B.L`;
const XETRA_SYM = `${PREFIX}A.DE`;
const US_PENDING_SYM = `${PREFIX}X.US`;
/** A real symbol: its USD quote comes from the registry, not from the prefix. */
const LSE_USD_SYM = "CPG.L";
const ALL_SYMBOLS = [TSE_SYM, LSE_SYM, XETRA_SYM, LSE_USD_SYM];
const CALENDAR_SOURCE = "test-wk-s16";
const KEY_PREFIX = "test:wk-s16:";

const TRADE_DATE = "2031-03-03";
const TSE_HOLIDAY = "2031-03-04";
const SETTLE_DATE = "2031-03-05";
const TSE_T_PLUS_2 = "2031-03-06";
const PREVIOUS_CLOSE_DATE = "2031-02-28";
const TSE_PLACED_AT = new Date("2031-03-03T01:07:00.000Z");
const TSE_BAR_10_00_MS = Date.parse("2031-03-03T01:00:00.000Z");
const TSE_BAR_10_15_MS = Date.parse("2031-03-03T01:15:00.000Z");
const TSE_BAR_10_30_MS = Date.parse("2031-03-03T01:30:00.000Z");
const TSE_BAR_LUNCH_MS = Date.parse("2031-03-03T02:30:00.000Z");
const TSE_BAR_12_30_MS = Date.parse("2031-03-03T03:30:00.000Z");
const TSE_MATCHER_NOW = new Date("2031-03-03T03:50:00.000Z");
const TSE_SETTLE_INSTANT = new Date("2031-03-06T01:00:00.000Z");
const EU_PLACED_AT = new Date("2031-03-03T09:07:00.000Z");
const EU_BAR_09_15_MS = Date.parse("2031-03-03T09:15:00.000Z");
const EU_CLOSE_PLUS_30M_GRACE = new Date("2031-03-03T17:00:15.000Z");
const EU_LAST_OK_BEFORE_CLOSE = "2031-03-03T16:29:00Z";

const USD_OPENING_CASH = 10_000_000;
const JPY_GRANT = 10_000_000;
const GBP_GRANT = 1_000_000;
const EUR_GRANT = 2_000_000;
const TSE_PRICE = 28_340;
const TSE_CEILING = 33_300;
const TSE_FLOOR = 23_340;
const TSE_LOT = 100;
const TSE_DEBIT = 283_684;
const LSE_PRICE = 123_450;
const LSE_QTY = 10;
const LSE_DEBIT = 12_420;
const LSE_AVG_COST_PENCE = 1_242; // (12 345 + 13 fee + 62 stamp duty) / 10 shares
const TSE_AVG_COST_YEN = 2_837; // (283 400 + 284 fee) / 100 shares, half-up
const LSE_USD_PRICE = 3_633;
const LSE_USD_DEBIT = 36_549; // 36 330 + 37 fee + 182 stamp duty cents
const LSE_USD_AVG_COST = 3_655;
const EU_PRICE = 65_000;
const HIGH_VOLUME = 1_000_000;
const MATCHER_BLOCK_MS = 50;
const SLOW_POLL_MS = 60_000;
const TWO_ENTRIES = 2;
const FIELD_PAIR_STEP = 2;
const PRICE_STEP = 10;
const TSE_DIP = 40;
const LSE_TOUCH_LOW = 123_000;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);
const createdStreams: string[] = [];

interface CalendarSeed {
  readonly market: InternationalMarket;
  readonly date: string;
  readonly opens: string | null;
  readonly closes: string | null;
  readonly breakStart?: string;
  readonly breakEnd?: string;
}

const TSE_DAY = { opens: "T00:00:00.000Z", closes: "T06:30:00.000Z", breakStart: "T02:30:00.000Z", breakEnd: "T03:30:00.000Z" };
const CALENDAR_SEEDS: readonly CalendarSeed[] = [
  ...[TRADE_DATE, SETTLE_DATE, TSE_T_PLUS_2].map((date) => ({
    market: "tse" as const,
    date,
    opens: `${date}${TSE_DAY.opens}`,
    closes: `${date}${TSE_DAY.closes}`,
    breakStart: `${date}${TSE_DAY.breakStart}`,
    breakEnd: `${date}${TSE_DAY.breakEnd}`,
  })),
  { market: "tse", date: TSE_HOLIDAY, opens: null, closes: null },
  ...(["xetra", "lse"] as const).flatMap((market) =>
    [TRADE_DATE, TSE_HOLIDAY, SETTLE_DATE].map((date) => ({ market, date, opens: `${date}T08:00:00.000Z`, closes: `${date}T16:30:00.000Z` })),
  ),
];

async function seedCalendars(): Promise<void> {
  for (const seed of CALENDAR_SEEDS) {
    const values = {
      is_trading_day: seed.opens !== null,
      opens_at: seed.opens === null ? null : new Date(seed.opens),
      closes_at: seed.closes === null ? null : new Date(seed.closes),
      break_starts_at: seed.breakStart === undefined ? null : new Date(seed.breakStart),
      break_ends_at: seed.breakEnd === undefined ? null : new Date(seed.breakEnd),
      source: CALENDAR_SOURCE,
    };
    await db
      .insertInto("trading_calendar")
      .values({ market: seed.market, date: seed.date, ...values })
      .onConflict((oc) => oc.columns(["market", "date"]).doUpdateSet(values))
      .execute();
  }
}

async function cleanup(): Promise<void> {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("ohlcv_1d").where("symbol", "in", ALL_SYMBOLS).execute();
  await db.deleteFrom("trading_calendar").where("source", "=", CALENDAR_SOURCE).execute();
  await deleteTestInstruments(db, PREFIX);
  await deleteTestInstruments(db, LSE_USD_SYM);
}

async function openFundedAccount(now: Date): Promise<string> {
  const userId = await createVerifiedTestUser(db, `wej-${randomUUID().slice(0, PRICE_STEP)}@${DOMAIN}`);
  const account = await openInternationalAccount(db, { userId, initialCash: USD_OPENING_CASH, now });
  const grants: ReadonlyArray<readonly [WalletCurrency, number]> = [["JPY", JPY_GRANT], ["GBP", GBP_GRANT], ["EUR", EUR_GRANT]];
  await db.transaction().execute(async (trx) => {
    for (const [unit, amount] of grants) {
      await postJournal(trx, {
        accountId: account.id,
        kind: "corporate_action",
        refType: "account",
        refId: account.id,
        tradingDate: TRADE_DATE,
        occurredAt: now,
        idempotencyKey: `wej-grant:${account.id}:${unit}`,
        postings: [
          { accountId: account.id, bucket: "cash.available", unit, amount, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit, amount: -amount, availableOn: null },
        ],
      });
    }
  });
  return account.id;
}

const MARKET_OF: Readonly<Record<string, "tse" | "lse" | "xetra">> = { [TSE_SYM]: "tse", [LSE_SYM]: "lse", [XETRA_SYM]: "xetra", [LSE_USD_SYM]: "lse" };

async function placeBuy(input: {
  readonly accountId: string;
  readonly symbol: string;
  readonly quantity: number;
  readonly limitPrice: number;
  readonly placedAt: Date;
  readonly limits: IntlMarketLimits;
}): Promise<string> {
  const instrument = (await loadTradableInstrument(db, input.symbol))!;
  const rules = await loadRuleSet(db, TRADE_DATE);
  const market = MARKET_OF[input.symbol]!;
  const draft = { clientOrderId: `wej-${randomUUID().slice(0, PRICE_STEP)}`, side: "buy" as const, type: "LO" as const, quantity: input.quantity, limitPrice: input.limitPrice };
  const result = await db.transaction().execute(async (trx) =>
    placeInternationalOrderInTx(trx, {
      account: await lockAccount(trx, input.accountId),
      draft,
      context: { instrument, phase: "CONT", limits: input.limits, rules, policy: intlMarketPolicyFor({ market, symbol: input.symbol, ftt: instrument.ftt }) },
      fingerprint: orderRequestFingerprint({ symbol: input.symbol, side: "buy", type: "LO", quantity: input.quantity, limitPrice: input.limitPrice }),
      now: input.placedAt,
      tradingDate: TRADE_DATE,
    }),
  );
  if (!result.ok) throw new Error(`test order rejected: ${result.code} ${result.detail}`);
  return result.order.id;
}

/** A US buy that settles on the same calendar date as the TSE lot, to prove each market settles alone. */
async function seedPendingUsLot(accountId: string): Promise<void> {
  await db.transaction().execute(async (trx) =>
    postJournal(trx, {
      accountId,
      kind: "corporate_action",
      refType: "account",
      refId: accountId,
      tradingDate: TRADE_DATE,
      occurredAt: TSE_PLACED_AT,
      idempotencyKey: `wej-us-lot:${accountId}`,
      postings: [
        { accountId, bucket: "sec.pending", unit: US_PENDING_SYM, amount: 1, availableOn: TSE_T_PLUS_2 },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: US_PENDING_SYM, amount: -1, availableOn: null },
      ],
    }),
  );
}

function bar(input: { readonly startMs: number; readonly open: number; readonly high: number; readonly low: number }) {
  return { startMs: input.startMs, open: input.open, high: input.high, low: input.low, close: input.open, volume: HIGH_VOLUME };
}

async function orderStatus(orderId: string): Promise<string> {
  const row = await db.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow();
  return row.status;
}

async function wallet(accountId: string, currency: WalletCurrency) {
  return (await readWallets(db, accountId)).find((entry) => entry.currency === currency)!;
}

async function averageCost(accountId: string, symbol: string): Promise<number> {
  const row = await db.selectFrom("positions").select("avg_cost")
    .where("account_id", "=", accountId).where("symbol", "=", symbol).executeTakeFirstOrThrow();
  return row.avg_cost;
}

const TSE_LIMITS: IntlMarketLimits = { ref: TSE_PRICE, ceiling: TSE_CEILING, floor: TSE_FLOOR };

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await cleanup();
  await seedCalendars();
  const stock = { kind: "stock", status: "listed" } as const;
  await db
    .insertInto("instruments")
    .values([
      { ...stock, symbol: TSE_SYM, exchange: "TSE", name: "WEJ Toyota", price_scale: 1, market: "tse", currency: "JPY" },
      { ...stock, symbol: LSE_SYM, exchange: "LSE", name: "WEJ Vodafone", price_scale: 2, market: "lse", currency: "GBP" },
      { ...stock, symbol: LSE_USD_SYM, exchange: "LSE", name: "Compass", price_scale: 2, market: "lse", currency: "USD" },
      { ...stock, symbol: XETRA_SYM, exchange: "XETRA", name: "WEJ SAP", price_scale: 2, market: "xetra", currency: "EUR" },
      { ...stock, symbol: US_PENDING_SYM, exchange: "NASDAQ", name: "WEJ US lot", price_scale: 2, market: "us", currency: "USD" },
    ])
    .execute();
  await db
    .insertInto("ohlcv_1d")
    .values({ symbol: TSE_SYM, date: PREVIOUS_CLOSE_DATE, open: TSE_PRICE, high: TSE_PRICE, low: TSE_PRICE, close: TSE_PRICE, volume: 1, source: CALENDAR_SOURCE })
    .execute();
});

afterEach(async () => {
  await redis.del("market:xetra:status", "market:xetra:last_ok", "market:lse:status", "market:lse:last_ok");
  if (createdStreams.length > 0) {
    await redis.del(...createdStreams);
    createdStreams.length = 0;
  }
});

afterAll(async () => {
  await cleanup();
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

const deps = {
  db,
  redis,
  rules: (date: string) => loadRuleSet(db, date),
  now: () => TSE_MATCHER_NOW,
  log: silentLog,
  channels: { tradeOrders: `${KEY_PREFIX}to:direct` },
};

describe("TSE matching and settlement (BR-182, BR-185, BR-186)", () => {
  it("skips the bar that started before the order, fills on the next, and settles T+2 over a TSE holiday (RFE9)", async () => {
    const accountId = await openFundedAccount(TSE_PLACED_AT);
    const orderId = await placeBuy({ accountId, symbol: TSE_SYM, quantity: TSE_LOT, limitPrice: TSE_PRICE, placedAt: TSE_PLACED_AT, limits: TSE_LIMITS });
    const early = bar({ startMs: TSE_BAR_10_00_MS, open: TSE_PRICE, high: TSE_PRICE, low: TSE_PRICE - TSE_DIP });
    expect(await applyBarFill(deps, { orderId, bar: early, feed: "sip" })).toBe("no_match");
    const touching = bar({ startMs: TSE_BAR_10_15_MS, open: TSE_PRICE, high: TSE_PRICE, low: TSE_PRICE - PRICE_STEP });
    expect(await applyBarFill(deps, { orderId, bar: touching, feed: "sip" })).toBe("filled");

    expect(await wallet(accountId, "JPY")).toEqual({ currency: "JPY", available: JPY_GRANT - TSE_DEBIT, held: 0 });
    expect(await averageCost(accountId, TSE_SYM)).toBe(TSE_AVG_COST_YEN);
    expect(await listPendingLots(db, accountId)).toEqual([{ symbol: TSE_SYM, availableOn: TSE_T_PLUS_2, quantity: TSE_LOT }]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);

    await seedPendingUsLot(accountId);
    await new SettlementTrigger({ db, log: silentLog, market: "us" }).onMarketTime(TSE_SETTLE_INSTANT);
    expect(await listPendingLots(db, accountId)).toHaveLength(TWO_ENTRIES);
    // 2031-03-06 01:00 UTC is already 03-06 in Tokyo but still 03-05 in New York: only the TSE lot is due.
    await new SettlementTrigger({ db, log: silentLog, market: "tse" }).onMarketTime(TSE_SETTLE_INSTANT);
    expect(await listPendingLots(db, accountId)).toEqual([{ symbol: US_PENDING_SYM, availableOn: TSE_T_PLUS_2, quantity: 1 }]);
  });

  it("RFE4 keeps a buy at the ceiling open while the bar is locked limit-up, then fills", async () => {
    const accountId = await openFundedAccount(TSE_PLACED_AT);
    const orderId = await placeBuy({ accountId, symbol: TSE_SYM, quantity: TSE_LOT, limitPrice: TSE_CEILING, placedAt: TSE_PLACED_AT, limits: TSE_LIMITS });
    const locked = bar({ startMs: TSE_BAR_10_15_MS, open: TSE_CEILING, high: TSE_CEILING, low: TSE_CEILING });
    expect(await applyBarFill(deps, { orderId, bar: locked, feed: "sip" })).toBe("no_match");
    const below = bar({ startMs: TSE_BAR_10_30_MS, open: TSE_CEILING - PRICE_STEP, high: TSE_CEILING - PRICE_STEP, low: TSE_CEILING - PRICE_STEP * TWO_ENTRIES });
    expect(await applyBarFill(deps, { orderId, bar: below, feed: "sip" })).toBe("filled");
  });
});

async function addStreamBar(stream: string, symbol: string, values: readonly number[]): Promise<void> {
  await redis.xadd(stream, "*", "v", "1", "sym", symbol, "b", JSON.stringify(values), "closed", "true");
}

async function waitForAck(stream: string, group: string, entries: number): Promise<void> {
  await waitUntil(async () => {
    const groups = (await redis.xinfo("GROUPS", stream)) as unknown[];
    return groups.some((raw) => {
      if (!Array.isArray(raw)) return false;
      const fields = new Map<string, unknown>();
      for (let index = 0; index + 1 < raw.length; index += FIELD_PAIR_STEP) fields.set(String(raw[index]), raw[index + 1]);
      return fields.get("name") === group && Number(fields.get("pending")) === 0 && Number(fields.get("entries-read")) >= entries;
    });
  }, `stream ${stream} to ack ${String(entries)} entries`);
}

describe("TSE lunch break on the 15-minute stream (D6)", () => {
  it("RFE6 ignores a bar starting 11:30 JST and fills on the 12:30 bar", async () => {
    const accountId = await openFundedAccount(TSE_PLACED_AT);
    const orderId = await placeBuy({ accountId, symbol: TSE_SYM, quantity: TSE_LOT, limitPrice: TSE_PRICE, placedAt: TSE_PLACED_AT, limits: TSE_LIMITS });
    const stream1m = `${KEY_PREFIX}1m:${randomUUID()}`;
    const stream15m = `${KEY_PREFIX}15m:${randomUUID()}`;
    createdStreams.push(stream1m, stream15m);
    await redis.xgroup("CREATE", stream1m, "g1m", "0", "MKSTREAM");
    await redis.xgroup("CREATE", stream15m, "g15m", "0", "MKSTREAM");
    const tradeOrders = `${KEY_PREFIX}to:${randomUUID()}`;
    const controller = new AbortController();
    const run = runMatcher(
      {
        ...deps, subscriber: sub, marketClockMode: "live",
        stream: stream1m, group: "g1m", stream15m, group15m: "g15m", consumer: "wej-1",
        blockMs: MATCHER_BLOCK_MS, graceMs: 0, usExpiryCheckIntervalMs: SLOW_POLL_MS,
        channels: { tradeOrders, sysSession: `${KEY_PREFIX}sys:${randomUUID()}` },
      },
      controller.signal,
    );
    try {
      await waitForSubscriber(redis, tradeOrders);
      await addStreamBar(stream15m, TSE_SYM, [TSE_BAR_LUNCH_MS, TSE_PRICE, TSE_PRICE, TSE_PRICE - PRICE_STEP, TSE_PRICE, HIGH_VOLUME]);
      await waitForAck(stream15m, "g15m", 1);
      expect(await orderStatus(orderId)).toBe("open");
      await addStreamBar(stream15m, TSE_SYM, [TSE_BAR_12_30_MS, TSE_PRICE, TSE_PRICE, TSE_PRICE - PRICE_STEP, TSE_PRICE, HIGH_VOLUME]);
      await waitForAck(stream15m, "g15m", TWO_ENTRIES);
      expect(await orderStatus(orderId)).toBe("filled");
    } finally {
      controller.abort();
      await run;
    }
  });
});

describe("EU matching and close expiry (BR-181, BR-176, BR-187)", () => {
  it("debits pence for the fill, the fee and the stamp duty, releasing the rest of the hold", async () => {
    const accountId = await openFundedAccount(EU_PLACED_AT);
    const orderId = await placeBuy({ accountId, symbol: LSE_SYM, quantity: LSE_QTY, limitPrice: LSE_PRICE, placedAt: EU_PLACED_AT, limits: { ref: LSE_PRICE } });
    const touching = bar({ startMs: EU_BAR_09_15_MS, open: LSE_PRICE, high: LSE_PRICE, low: LSE_TOUCH_LOW });
    expect(await applyBarFill({ ...deps, now: () => EU_PLACED_AT }, { orderId, bar: touching, feed: "sip" })).toBe("filled");
    expect(await wallet(accountId, "GBP")).toEqual({ currency: "GBP", available: GBP_GRANT - LSE_DEBIT, held: 0 });
    expect(await averageCost(accountId, LSE_SYM)).toBe(LSE_AVG_COST_PENCE);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("debits the USD wallet for an LSE line that trades in dollars (BR-172)", async () => {
    const accountId = await openFundedAccount(EU_PLACED_AT);
    const orderId = await placeBuy({ accountId, symbol: LSE_USD_SYM, quantity: LSE_QTY, limitPrice: LSE_USD_PRICE, placedAt: EU_PLACED_AT, limits: { ref: LSE_USD_PRICE } });
    const touching = bar({ startMs: EU_BAR_09_15_MS, open: LSE_USD_PRICE, high: LSE_USD_PRICE, low: LSE_USD_PRICE - PRICE_STEP });
    expect(await applyBarFill({ ...deps, now: () => EU_PLACED_AT }, { orderId, bar: touching, feed: "sip" })).toBe("filled");
    expect(await wallet(accountId, "USD")).toEqual({ currency: "USD", available: USD_OPENING_CASH - LSE_USD_DEBIT, held: 0 });
    expect(await wallet(accountId, "GBP")).toEqual({ currency: "GBP", available: GBP_GRANT, held: 0 });
    expect(await averageCost(accountId, LSE_USD_SYM)).toBe(LSE_USD_AVG_COST);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("RFE7 keeps XETRA orders while XETRA is degraded at the close; LSE orders expire; TSE orders are untouched", async () => {
    const accountId = await openFundedAccount(EU_PLACED_AT);
    const xetraOrder = await placeBuy({ accountId, symbol: XETRA_SYM, quantity: 1, limitPrice: EU_PRICE, placedAt: EU_PLACED_AT, limits: { ref: EU_PRICE } });
    const lseOrder = await placeBuy({ accountId, symbol: LSE_SYM, quantity: 1, limitPrice: LSE_PRICE, placedAt: EU_PLACED_AT, limits: { ref: LSE_PRICE } });
    const tseOrder = await placeBuy({ accountId, symbol: TSE_SYM, quantity: TSE_LOT, limitPrice: TSE_PRICE, placedAt: TSE_PLACED_AT, limits: TSE_LIMITS });
    await redis.mset({ "market:xetra:status": "degraded", "market:lse:status": "open", "market:lse:last_ok": EU_LAST_OK_BEFORE_CLOSE });

    const atClose = { ...deps, now: () => EU_CLOSE_PLUS_30M_GRACE };
    expect(await expireUsOrdersIfClosed(atClose, { market: "xetra", now: EU_CLOSE_PLUS_30M_GRACE, graceMs: 0 })).toEqual({ stage: "deferred_degraded", expired: 0 });
    expect(await expireUsOrdersIfClosed(atClose, { market: "lse", now: EU_CLOSE_PLUS_30M_GRACE, graceMs: 0 })).toMatchObject({ stage: "all" });
    expect(await orderStatus(xetraOrder)).toBe("open");
    expect(await orderStatus(lseOrder)).toBe("expired");
    expect(await orderStatus(tseOrder)).toBe("open");
    expect((await wallet(accountId, "GBP")).held).toBe(0);
  });
});
