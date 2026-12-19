import { closeDb, createDb } from "@gemtrade/db";
import { derivativesPolicy, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createTestFutureContract,
  createTestInstrument,
  createTestWarrant,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  loadFuturesContract,
  openInternationalAccount,
  loadRuleSet,
  lockAccount,
  lockFuturesPosition,
  postJournal,
  saveFuturesPositionPrices,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  placeTestOrder,
  silentLog,
  TEST_DATABASE_URL,
  TEST_VALKEY_DB,
  TEST_VALKEY_URL,
  waitForSubscriber,
  waitUntil,
} from "../matcher/test-support.js";
import { createEodJobs } from "./jobs.js";

const DOMAIN = "wk-eod-jobs.example";
const PREFIX = "S6EOD_";
const STOCK_SYM = `${PREFIX}S1`;
const DELISTED_SYM = `${PREFIX}DEL`;
const BUY_DATE = "2026-11-23";
const SETTLE_DATE = "2026-11-25";
const PAY_DATE = "2026-11-26";
const NOW_AT = new Date("2026-11-25T01:00:00.000Z");
// eslint-disable-next-line sonarjs/no-duplicate-string -- same ledger bucket literal as the pre-existing VN seeds in this file
const SYS_MARKET = "sys.market";
const US_EX_DATE = "2026-11-24";
const US_PAY_DATE = "2026-12-01";
const US_INITIAL_USD = 1_000_000;
const US_HOLDER_QTY = 100;
const US_DIVIDEND_RATE_1E4 = 2_700; // 0.27 USD in 1/10,000 USD (I5)
const US_DIVIDEND_CENTS = 27;
const US_RATE_SCALE = 2;
const US_SPLIT_QTY = 3;
const SPLIT_NUMERATOR = 3;
const SPLIT_DENOMINATOR = 2;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: STOCK_SYM, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: DELISTED_SYM, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: STOCK_SYM, trading_date: BUY_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "dnse" },
      { symbol: DELISTED_SYM, trading_date: BUY_DATE, ref: 20_000, ceil: 21_400, floor: 18_600, source: "dnse" },
    ])
    .execute();
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("corporate_actions").where("symbol", "like", `${PREFIX}%`).execute();
  await redis.flushdb();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await db.deleteFrom("corporate_actions").where("symbol", "like", `${PREFIX}%`).execute();
  await redis.quit();
  await closeDb(db);
});

function makeJobs() {
  return createEodJobs({
    db,
    redis,
    rules: (tradingDate) => loadRuleSet(db, tradingDate),
    now: () => NOW_AT,
    log: silentLog,
    channels: { tradeOrders: "test:eod:orders" },
  });
}

describe("eod jobs registry", () => {
  it("settle-t2 settles a due lot and reports rows 1, then 0", async () => {
    const userId = await createVerifiedTestUser(db, `eod1@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW_AT });
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId: base.id,
        kind: "order_fill",
        refType: "order",
        refId: base.id,
        tradingDate: BUY_DATE,
        occurredAt: NOW_AT,
        idempotencyKey: `eod-pending:${base.id}`,
        postings: [
          { accountId: base.id, bucket: "sec.pending", unit: STOCK_SYM, amount: 100, availableOn: SETTLE_DATE },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: STOCK_SYM, amount: -100, availableOn: null },
        ],
      }),
    );

    const jobs = makeJobs();
    const first = await jobs["settle-t2"](SETTLE_DATE);
    expect(first).toMatchObject({ job: "settle-t2", status: "success", rows: 1 });
    const second = await jobs["settle-t2"](SETTLE_DATE);
    expect(second).toMatchObject({ job: "settle-t2", status: "success", rows: 0 });
  });
});

describe("eod jobs corporate actions", () => {

  it("apply-corporate-actions pays dividend on payment date", async () => {
    const userId = await createVerifiedTestUser(db, `eod2@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW_AT });
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId: base.id,
        kind: "order_fill",
        refType: "order",
        refId: base.id,
        tradingDate: BUY_DATE,
        occurredAt: NOW_AT,
        idempotencyKey: `eod-div:${base.id}`,
        postings: [
          { accountId: base.id, bucket: "sec.available", unit: STOCK_SYM, amount: 100, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: STOCK_SYM, amount: -100, availableOn: null },
        ],
      }),
    );
    await db
      .insertInto("corporate_actions")
      .values({
        symbol: STOCK_SYM,
        kind: "cash_dividend",
        ex_date: "2026-11-24",
        record_date: "2026-11-24",
        payment_date: PAY_DATE,
        cash_per_share: 1000,
        status: "confirmed",
        source: "dnse",
      })
      .execute();

    const result = await makeJobs()["apply-corporate-actions"](PAY_DATE);
    expect(result).toMatchObject({ job: "apply-corporate-actions", status: "success", rows: 1 });
  });
});

const US_SYM = `${PREFIX}NV.US`;
const SPLIT_SYM = `${PREFIX}SP.US`;
const TSE_SYM = `${PREFIX}TY.T`;
const TSE_HOLDER_QTY = 100;
const TSE_DIVIDEND_RATE = 5_000; // 50 yen per share, x 100
const TSE_DIVIDEND_YEN = 5_000;

async function usHolder(email: string, symbol: string, qty: number): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${email}@${DOMAIN}`);
  const account = await openInternationalAccount(db, { userId, initialCash: US_INITIAL_USD, now: NOW_AT });
  await db.transaction().execute((trx) =>
    postJournal(trx, {
      accountId: account.id, kind: "order_fill", refType: "order", refId: account.id, tradingDate: BUY_DATE,
      occurredAt: NOW_AT, idempotencyKey: `us-seed:${account.id}:${symbol}`,
      postings: [
        { accountId: account.id, bucket: "sec.available", unit: symbol, amount: qty, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: SYS_MARKET, unit: symbol, amount: -qty, availableOn: null },
      ],
    }),
  );
  return account.id;
}

beforeAll(async () => {
  for (const symbol of [US_SYM, SPLIT_SYM]) {
    await db.insertInto("instruments").values({
      symbol, exchange: "NASDAQ", kind: "stock", market: "us", currency: "USD", price_scale: 2,
    }).execute();
  }
  await db.insertInto("instruments").values({
    symbol: TSE_SYM, exchange: "TSE", kind: "stock", market: "tse", currency: "JPY", price_scale: 1,
  }).execute();
});

describe("eod jobs US corporate actions (RF15)", () => {

  it("apply-us-corporate-actions pays a US dividend in USD on the payment date, once; the VN job leaves it alone (I1)", async () => {
    const accountId = await usHolder("us-div", US_SYM, US_HOLDER_QTY);
    await db.insertInto("corporate_actions").values({
      symbol: US_SYM, kind: "cash_dividend", ex_date: US_EX_DATE, payment_date: US_PAY_DATE,
      cash_per_share: US_DIVIDEND_RATE_1E4, cash_per_share_scale: US_RATE_SCALE, status: "single_source", source: "yahoo",
    }).execute();

    const jobs = makeJobs();
    expect(await jobs["apply-corporate-actions"](US_PAY_DATE)).toMatchObject({ status: "success", rows: 0 });
    expect(await jobs["apply-us-corporate-actions"]("2026-11-30")).toMatchObject({ status: "success", rows: 0 });
    const paid = await jobs["apply-us-corporate-actions"](US_PAY_DATE);
    expect(paid).toMatchObject({
      job: "apply-us-corporate-actions", status: "success", rows: 1, detail: { actionsApplied: 1, journalsPosted: 1 },
    });
    expect(await jobs["apply-us-corporate-actions"](US_PAY_DATE)).toMatchObject({ rows: 0 });

    const wallet = await db.selectFrom("wallet_balances").select("available")
      .where("account_id", "=", accountId).where("currency", "=", "USD").executeTakeFirstOrThrow();
    expect(wallet.available).toBe(US_INITIAL_USD + US_HOLDER_QTY * US_DIVIDEND_CENTS);
  });

  it("reports partial and leaves holdings alone when a split cannot pay its fractional share", async () => {
    const accountId = await usHolder("us-split", SPLIT_SYM, US_SPLIT_QTY);
    await db.insertInto("corporate_actions").values({
      symbol: SPLIT_SYM, kind: "split", ex_date: US_EX_DATE, ratio_numerator: SPLIT_NUMERATOR,
      ratio_denominator: SPLIT_DENOMINATOR, status: "single_source", source: "yahoo",
    }).execute();

    expect(await makeJobs()["apply-corporate-actions"](US_EX_DATE)).toMatchObject({ status: "success", rows: 0 });
    const result = await makeJobs()["apply-us-corporate-actions"](US_EX_DATE);

    expect(result).toMatchObject({ status: "partial", detail: { actionsFailed: 1, actionsApplied: 0 } });
    const position = await db.selectFrom("positions").select("qty_available")
      .where("account_id", "=", accountId).where("symbol", "=", SPLIT_SYM).executeTakeFirstOrThrow();
    expect(position.qty_available).toBe(US_SPLIT_QTY);
  });
});

describe("eod jobs EU/JP corporate actions (BR-195)", () => {
  it("apply-tse-corporate-actions pays a TSE dividend in JPY on the fallback date; the US job leaves it alone", async () => {
    const accountId = await usHolder("tse-div", TSE_SYM, TSE_HOLDER_QTY);
    await db.insertInto("corporate_actions").values({
      symbol: TSE_SYM, kind: "cash_dividend", ex_date: US_EX_DATE, payment_date: null,
      cash_per_share: TSE_DIVIDEND_RATE, cash_per_share_scale: US_RATE_SCALE, status: "single_source", source: "yahoo",
    }).execute();

    const jobs = makeJobs();
    expect(await jobs["apply-us-corporate-actions"](US_PAY_DATE)).toMatchObject({ rows: 0 });
    expect(await jobs["apply-eu-corporate-actions"](US_PAY_DATE)).toMatchObject({ job: "apply-eu-corporate-actions", rows: 0 });
    expect(await jobs["apply-tse-corporate-actions"](US_PAY_DATE)).toMatchObject({
      job: "apply-tse-corporate-actions", status: "success", rows: 1, detail: { actionsApplied: 1 },
    });

    const wallet = await db.selectFrom("wallet_balances").select("available")
      .where("account_id", "=", accountId).where("currency", "=", "JPY").executeTakeFirstOrThrow();
    expect(wallet.available).toBe(TSE_DIVIDEND_YEN);
  });
});

async function seedExpireFixtures(accountId: string, rules: Awaited<ReturnType<typeof loadRuleSet>>): Promise<string> {
  await db.transaction().execute((trx) =>
    postJournal(trx, {
      accountId,
      kind: "order_fill",
      refType: "order",
      refId: accountId,
      tradingDate: BUY_DATE,
      occurredAt: NOW_AT,
      idempotencyKey: `eod-delist:${accountId}`,
      postings: [
        { accountId, bucket: "sec.available", unit: DELISTED_SYM, amount: 100, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: DELISTED_SYM, amount: -100, availableOn: null },
      ],
    }),
  );
  const orderId = await placeTestOrder(db, {
    accountId, symbol: DELISTED_SYM, side: "sell", type: "LO",
    quantity: 100, limitPrice: 20_000, placedAt: NOW_AT, tradingDate: BUY_DATE, rules,
  });
  await db.updateTable("instruments").set({ status: "delisted" }).where("symbol", "=", DELISTED_SYM).execute();
  const cwSym = `${PREFIX}CW`;
  await createTestWarrant(db, {
    symbol: cwSym, underlying: STOCK_SYM, exercisePrice: 40_000,
    conversionRatio: "4.0000", maturityDate: PAY_DATE, lastTradingDate: "2026-11-24",
  });
  await db.transaction().execute((trx) =>
    postJournal(trx, {
      accountId,
      kind: "order_fill",
      refType: "order",
      refId: accountId,
      tradingDate: BUY_DATE,
      occurredAt: NOW_AT,
      idempotencyKey: `eod-cw:${accountId}`,
      postings: [
        { accountId, bucket: "sec.available", unit: cwSym, amount: 100, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: cwSym, amount: -100, availableOn: null },
      ],
    }),
  );
  return orderId;
}

describe("eod jobs expiry & reconcile", () => {
  it("expire-instruments expires open sell on delisted stock, releasing sec.held, and reports missingPrices -> partial", async () => {
    const userId = await createVerifiedTestUser(db, `eod3@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW_AT });
    const rules = await loadRuleSet(db, BUY_DATE);
    const orderId = await seedExpireFixtures(base.id, rules);

    const res = await makeJobs()["expire-instruments"](PAY_DATE);
    expect(res.status).toBe("partial");
    expect(res.detail).toMatchObject({ ordersExpired: 1 });
    const ord = await db.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(ord.status).toBe("expired");
    const pos = await db
      .selectFrom("positions")
      .select(["qty_available", "qty_held"])
      .where("account_id", "=", base.id)
      .where("symbol", "=", DELISTED_SYM)
      .executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_available: 100, qty_held: 0 });
  });

  it("reconcile-ledger -> success with mismatchCount 0, then failed after projection tampered", async () => {
    const userId = await createVerifiedTestUser(db, `eod4@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW_AT });
    const jobs = makeJobs();

    const clean = await jobs["reconcile-ledger"](PAY_DATE);
    expect(clean).toMatchObject({ job: "reconcile-ledger", status: "success", detail: { mismatchCount: 0 } });

    await db.updateTable("cash_balances").set({ available: 999 }).where("account_id", "=", base.id).execute();
    try {
      const broken = await jobs["reconcile-ledger"](PAY_DATE);
      expect(broken.status).toBe("failed");
      expect((broken.detail as { mismatchCount: number }).mismatchCount).toBeGreaterThan(0);
    } finally {
      await db.updateTable("cash_balances").set({ available: 1_000_000_000 }).where("account_id", "=", base.id).execute();
    }
  });
});

async function seedFuturesLongPosition(input: {
  readonly email: string;
  readonly symbol: string;
  readonly lastTradingDate: string;
  readonly price: number;
  readonly tradingDate: string;
  readonly key: string;
}): Promise<{ readonly userId: string; readonly accountId: string }> {
  await createTestFutureContract(db, { symbol: input.symbol, lastTradingDate: input.lastTradingDate });
  const userId = await createVerifiedTestUser(db, input.email);
  const { derivatives } = await ensurePersonalAccounts(db, { userId, now: NOW_AT });
  const contract = (await loadFuturesContract(db, input.symbol))!;
  const rules = (await loadRuleSet(db, BUY_DATE)).futures;

  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, derivatives.id);
    const pos = await lockFuturesPosition(trx, { accountId: derivatives.id, symbol: input.symbol });
    const outcome = derivativesPolicy.fillPostings({
      accountId: derivatives.id,
      symbol: input.symbol,
      side: "buy",
      fill: { quantity: 1, price: input.price },
      position: pos,
      contract,
      rules,
    });
    await postJournal(trx, {
      accountId: derivatives.id,
      kind: "order_fill",
      refType: "account",
      refId: derivatives.id,
      tradingDate: input.tradingDate,
      occurredAt: NOW_AT,
      idempotencyKey: input.key,
      postings: outcome.postings,
    });
    await saveFuturesPositionPrices(trx, {
      accountId: derivatives.id,
      symbol: input.symbol,
      position: outcome.next,
    });
  });

  return { userId, accountId: derivatives.id };
}

describe("eod jobs mark-to-market", () => {
  it("mark-to-market returns partial with missingPrices", async () => {
    const futSym = `${PREFIX}FUT`;
    await seedFuturesLongPosition({
      email: `eod5@${DOMAIN}`,
      symbol: futSym,
      lastTradingDate: "2030-03-21",
      price: 13_000,
      tradingDate: BUY_DATE,
      key: `eod-mtm-open:${futSym}`,
    });

    const result = await makeJobs()["mark-to-market"](PAY_DATE);
    expect(result).toMatchObject({
      job: "mark-to-market",
      tradingDate: PAY_DATE,
      status: "partial",
      rows: 0,
      detail: { missingPrices: [futSym] },
    });
  });
});

describe("eod jobs futures expiry", () => {
  it("expire-instruments settles expired futures and publishes futures_settled notification", async () => {
    const futSym = `${PREFIX}FX`;
    const lastTradingDate = "2031-02-20";
    const runDate = "2031-02-21";
    const { userId } = await seedFuturesLongPosition({
      email: `eod6@${DOMAIN}`,
      symbol: futSym,
      lastTradingDate,
      price: 13_100,
      tradingDate: lastTradingDate,
      key: `eod-fx-open:${futSym}`,
    });
    await db
      .insertInto("ohlcv_1d")
      .values({
        symbol: "VN30",
        date: lastTradingDate,
        open: 131_234,
        high: 131_234,
        low: 131_234,
        close: 131_234,
        volume: 100,
        source: "ohlcv_1m",
      })
      .onConflict((oc) => oc.columns(["symbol", "date"]).doUpdateSet({ close: 131_234 }))
      .execute();

    const subscriber = new Redis(TEST_VALKEY_URL);
    const channel = `user:${userId}`;
    const received: string[] = [];
    try {
      await subscriber.subscribe(channel);
      subscriber.on("message", (_channel, message) => {
        received.push(message);
      });
      await waitForSubscriber(redis, channel);

      const result = await makeJobs()["expire-instruments"](runDate);
      expect(result.detail).toMatchObject({
        futuresContracts: [futSym],
        futuresAccounts: 1,
      });

      await waitUntil(async () => received.some((raw) => raw.includes("futures_settled")), "futures_settled event");
      expect(received.some((raw) => raw.includes("futures_settled"))).toBe(true);
    } finally {
      await subscriber.quit();
      await db.deleteFrom("ohlcv_1d").where("symbol", "=", "VN30").where("date", "=", lastTradingDate).execute();
    }
  });
});
