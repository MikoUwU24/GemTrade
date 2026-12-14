import { FX_SPREAD_BPS, INTERNATIONAL_INITIAL_CASH, type WalletCurrency } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { applyFx, fxQuote, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createVerifiedTestUser,
  deleteTestUsers,
  fxHoldPostings,
  insertFxOrder,
  lockAccount,
  openInternationalAccount,
  postJournal,
  readWallets,
  reconcileAccount,
} from "@gemtrade/trading-store";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { silentLog, TEST_DATABASE_URL, waitUntil } from "../matcher/test-support.js";
import { type FxOrderSettled, processPendingFxOrders, startFxLoop } from "./fx-loop.js";

const DOMAIN = "wk-fx-s15.example";
const TEST_SOURCE = "test-s15-fx-worker";
const RATE_EURUSD_1_10 = "1.10000000";
const RATE_EURUSD_1_25 = "1.25000000";
const RATE_USDJPY_150 = "150.00000000";
const T_10_00 = new Date("2030-06-10T10:00:00.000Z");
const T_10_05 = new Date("2030-06-10T10:05:00.000Z");
const T_10_07 = new Date("2030-06-10T10:07:00.000Z");
const T_10_10 = new Date("2030-06-10T10:10:00.000Z");
const T_10_15 = new Date("2030-06-10T10:15:00.000Z");
const T_10_16 = new Date("2030-06-10T10:16:00.000Z");
const T_10_18 = new Date("2030-06-10T10:18:00.000Z");
const T_10_20 = new Date("2030-06-10T10:20:00.000Z");
const T_11_06_59 = new Date("2030-06-10T11:06:59.000Z");
const T_11_07_00 = new Date("2030-06-10T11:07:00.000Z");
const T_11_10_00 = new Date("2030-06-10T11:10:00.000Z");
const T_11_15_00 = new Date("2030-06-10T11:15:00.000Z");
const EXCHANGE_USD_CENTS = 100_000;
const ROUND_TRIP_USD_CENTS = 1_000_000;
const EXPECTED_ROUND_TRIP_EUR = 799_200;
const EXPECTED_ROUND_TRIP_USD_BACK = 998_001;
const EXPECTED_ROUND_TRIP_LOSS = 1_999;
const CROSS_EUR_CENTS = 50_000;
const LOOP_POLL_MS = 25;
const ONE_JPY = 1;
const EXPECTED_FILL_POSTINGS = 4;

const db = createDb(TEST_DATABASE_URL);
const noPublish = async (): Promise<void> => {};
const dbSecond = createDb(TEST_DATABASE_URL);

async function cleanupTestData(): Promise<void> {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("fx_rates").where("source", "=", TEST_SOURCE).execute();
}

async function createInternationalAccount(name: string, now: Date): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const account = await openInternationalAccount(db, {
    userId,
    initialCash: INTERNATIONAL_INITIAL_CASH,
    now,
  });
  return account.id;
}

async function grantCurrency(input: {
  readonly accountId: string;
  readonly currency: WalletCurrency;
  readonly amount: number;
  readonly now: Date;
  readonly key: string;
}): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    await postJournal(trx, {
      accountId: input.accountId,
      kind: "corporate_action",
      refType: "account",
      refId: input.accountId,
      tradingDate: "2030-06-10",
      occurredAt: input.now,
      idempotencyKey: input.key,
      postings: [
        { accountId: input.accountId, bucket: "cash.available", unit: input.currency, amount: input.amount, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: input.currency, amount: -input.amount, availableOn: null },
      ],
    });
  });
}

async function seedPendingFxOrder(input: {
  readonly accountId: string;
  readonly clientOrderId: string;
  readonly from: WalletCurrency;
  readonly to: WalletCurrency;
  readonly amount: number;
  readonly placedAt: Date;
}): Promise<string> {
  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    const inserted = await insertFxOrder(trx, input);
    await postJournal(trx, {
      accountId: input.accountId,
      kind: "fx_hold",
      refType: "fx_order",
      refId: inserted.id,
      tradingDate: "2030-06-10",
      occurredAt: input.placedAt,
      idempotencyKey: `fx_hold:${inserted.id}`,
      postings: fxHoldPostings({
        accountId: input.accountId,
        currency: input.from,
        amount: input.amount,
      }),
    });
    return inserted.id;
  });
}

async function assertUsdEurFillLedger(input: {
  readonly accountId: string;
  readonly orderId: string;
  readonly amountTo: number;
}): Promise<void> {
  const journal = await db
    .selectFrom("ledger_journals")
    .select(["id", "kind", "ref_type", "ref_id", "occurred_at"])
    .where("idempotency_key", "=", `fx_fill:${input.orderId}`)
    .executeTakeFirstOrThrow();
  expect(journal).toMatchObject({ kind: "fx_fill", ref_type: "fx_order", ref_id: input.orderId, occurred_at: T_10_15 });

  const postings = await db
    .selectFrom("ledger_postings")
    .select(["account_id", "bucket", "unit", "amount"])
    .where("journal_id", "=", journal.id)
    .execute();
  expect(postings).toHaveLength(EXPECTED_FILL_POSTINGS);
  expect(postings).toEqual(
    expect.arrayContaining([
      { account_id: input.accountId, bucket: "cash.held", unit: "USD", amount: -EXCHANGE_USD_CENTS },
      { account_id: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "USD", amount: EXCHANGE_USD_CENTS },
      { account_id: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "EUR", amount: -input.amountTo },
      { account_id: input.accountId, bucket: "cash.available", unit: "EUR", amount: input.amountTo },
    ]),
  );
}

beforeAll(async () => {
  await cleanupTestData();
});

beforeEach(async () => {
  await cleanupTestData();
});

afterAll(async () => {
  await cleanupTestData();
  await closeDb(dbSecond);
  await closeDb(db);
});

describe("FX worker — RF11 next-rate fill & balanced ledger", () => {
  it("RF11: fills order placed at 10:07 at the 10:15 rate (never 10:00), applies 10 bps spread, and posts 4 balanced legs", async () => {
    const accountId = await createInternationalAccount("rf11-next-rate", T_10_00);
    const orderId = await seedPendingFxOrder({
      accountId,
      clientOrderId: "rf11-1",
      from: "USD",
      to: "EUR",
      amount: EXCHANGE_USD_CENTS,
      placedAt: T_10_07,
    });
    await db
      .insertInto("fx_rates")
      .values([
        { pair: "EURUSD", ts: T_10_00, rate: RATE_EURUSD_1_25, source: TEST_SOURCE },
        { pair: "EURUSD", ts: T_10_15, rate: RATE_EURUSD_1_10, source: TEST_SOURCE },
      ])
      .execute();

    expect(await processPendingFxOrders({ db, now: () => T_10_16, log: silentLog, publish: noPublish })).toEqual({
      filled: 1,
      expired: 0,
      pending: 0,
    });

    const expectedAmountTo = applyFx({
      amountFromMinor: EXCHANGE_USD_CENTS,
      from: "USD",
      to: "EUR",
      rate: fxQuote("USD", "EUR", { EURUSD: RATE_EURUSD_1_10, GBPUSD: "1", USDJPY: "1" }),
      spreadBps: FX_SPREAD_BPS,
    });
    const row = await db.selectFrom("fx_orders").selectAll().where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(row.status).toBe("filled");
    expect(row.filled_at).toEqual(T_10_15);
    expect(row.amount_to).toBe(expectedAmountTo);
    expect(row.rate).toBe("0.90818181");

    await assertUsdEurFillLedger({ accountId, orderId, amountTo: expectedAmountTo });
    expect(await readWallets(db, accountId)).toEqual([
      { currency: "USD", available: INTERNATIONAL_INITIAL_CASH - EXCHANGE_USD_CENTS, held: 0 },
      { currency: "EUR", available: expectedAmountTo, held: 0 },
      { currency: "GBP", available: 0, held: 0 },
      { currency: "JPY", available: 0, held: 0 },
    ]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
    expect(await processPendingFxOrders({ db, now: () => T_10_16, log: silentLog, publish: noPublish })).toEqual({
      filled: 0,
      expired: 0,
      pending: 0,
    });
  });
});

describe("FX worker — RF11 cross-pair rates", () => {
  it("RF11: cross-pair EUR->JPY requires both EURUSD and USDJPY with ts >= placedAt (never stale rates)", async () => {
    const accountId = await createInternationalAccount("rf11-cross", T_10_00);
    await grantCurrency({ accountId, currency: "EUR", amount: CROSS_EUR_CENTS, now: T_10_00, key: `grant-eur:${accountId}` });
    const orderId = await seedPendingFxOrder({
      accountId,
      clientOrderId: "rf11-cross-1",
      from: "EUR",
      to: "JPY",
      amount: CROSS_EUR_CENTS,
      placedAt: T_10_07,
    });
    await db
      .insertInto("fx_rates")
      .values([
        { pair: "EURUSD", ts: T_10_00, rate: "1.20000000", source: TEST_SOURCE },
        { pair: "USDJPY", ts: T_10_15, rate: RATE_USDJPY_150, source: TEST_SOURCE },
      ])
      .execute();

    expect(await processPendingFxOrders({ db, now: () => T_10_16, log: silentLog, publish: noPublish })).toEqual({
      filled: 0,
      expired: 0,
      pending: 1,
    });

    await db.insertInto("fx_rates").values({ pair: "EURUSD", ts: T_10_18, rate: RATE_EURUSD_1_10, source: TEST_SOURCE }).execute();
    expect(await processPendingFxOrders({ db, now: () => T_10_20, log: silentLog, publish: noPublish })).toEqual({
      filled: 1,
      expired: 0,
      pending: 0,
    });

    const expectedJpy = applyFx({
      amountFromMinor: CROSS_EUR_CENTS,
      from: "EUR",
      to: "JPY",
      rate: fxQuote("EUR", "JPY", { EURUSD: RATE_EURUSD_1_10, GBPUSD: "1", USDJPY: RATE_USDJPY_150 }),
      spreadBps: FX_SPREAD_BPS,
    });
    const row = await db.selectFrom("fx_orders").selectAll().where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(row.status).toBe("filled");
    expect(row.filled_at).toEqual(T_10_18);
    expect(row.amount_to).toBe(expectedJpy);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("FX worker — RF11 round-trip spread", () => {
  it("RF11: USD->EUR->USD round trip loses exact two 0.1% spreads", async () => {
    const accountId = await createInternationalAccount("rf11-roundtrip", T_10_00);

    await seedPendingFxOrder({
      accountId,
      clientOrderId: "rt-leg-1",
      from: "USD",
      to: "EUR",
      amount: ROUND_TRIP_USD_CENTS,
      placedAt: T_10_00,
    });
    await db.insertInto("fx_rates").values({ pair: "EURUSD", ts: T_10_05, rate: RATE_EURUSD_1_25, source: TEST_SOURCE }).execute();
    expect(await processPendingFxOrders({ db, now: () => T_10_07, log: silentLog, publish: noPublish })).toEqual({ filled: 1, expired: 0, pending: 0 });

    const eurWallet = (await readWallets(db, accountId)).find((wallet) => wallet.currency === "EUR");
    expect(eurWallet).toEqual({ currency: "EUR", available: EXPECTED_ROUND_TRIP_EUR, held: 0 });

    await seedPendingFxOrder({
      accountId,
      clientOrderId: "rt-leg-2",
      from: "EUR",
      to: "USD",
      amount: EXPECTED_ROUND_TRIP_EUR,
      placedAt: T_10_10,
    });
    await db.insertInto("fx_rates").values({ pair: "EURUSD", ts: T_10_15, rate: RATE_EURUSD_1_25, source: TEST_SOURCE }).execute();
    expect(await processPendingFxOrders({ db, now: () => T_10_16, log: silentLog, publish: noPublish })).toEqual({ filled: 1, expired: 0, pending: 0 });

    const walletsAfterLeg2 = await readWallets(db, accountId);
    const usdFinal = walletsAfterLeg2.find((wallet) => wallet.currency === "USD")!;
    expect(walletsAfterLeg2.find((wallet) => wallet.currency === "EUR")).toEqual({ currency: "EUR", available: 0, held: 0 });
    expect(usdFinal.held).toBe(0);
    expect(INTERNATIONAL_INITIAL_CASH - usdFinal.available).toBe(EXPECTED_ROUND_TRIP_LOSS);
    expect(ROUND_TRIP_USD_CENTS - EXPECTED_ROUND_TRIP_LOSS).toBe(EXPECTED_ROUND_TRIP_USD_BACK);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("FX worker — RF11 expiry & degenerate zero-output", () => {
  it("RF11: expires pending order after 60 min without an eligible rate and releases hold", async () => {
    const accountId = await createInternationalAccount("rf11-expire", T_10_00);
    const orderId = await seedPendingFxOrder({
      accountId,
      clientOrderId: "rf11-exp-1",
      from: "USD",
      to: "EUR",
      amount: EXCHANGE_USD_CENTS,
      placedAt: T_10_07,
    });
    await db.insertInto("fx_rates").values({ pair: "EURUSD", ts: T_10_00, rate: RATE_EURUSD_1_10, source: TEST_SOURCE }).execute();

    expect(await processPendingFxOrders({ db, now: () => T_11_06_59, log: silentLog, publish: noPublish })).toEqual({ filled: 0, expired: 0, pending: 1 });
    expect(await processPendingFxOrders({ db, now: () => T_11_07_00, log: silentLog, publish: noPublish })).toEqual({ filled: 0, expired: 1, pending: 0 });

    const row = await db.selectFrom("fx_orders").selectAll().where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "expired", filled_at: null, amount_to: null, rate: null });
    const usdWallet = (await readWallets(db, accountId)).find((wallet) => wallet.currency === "USD");
    expect(usdWallet).toEqual({ currency: "USD", available: INTERNATIONAL_INITIAL_CASH, held: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("RF11: does not fill an overdue order with a rate arriving after the 60-min window", async () => {
    const accountId = await createInternationalAccount("rf11-late", T_10_00);
    const lateOrderId = await seedPendingFxOrder({
      accountId,
      clientOrderId: "rf11-exp-late",
      from: "USD",
      to: "EUR",
      amount: EXCHANGE_USD_CENTS,
      placedAt: T_10_07,
    });
    await db.insertInto("fx_rates").values({ pair: "EURUSD", ts: T_11_10_00, rate: RATE_EURUSD_1_10, source: TEST_SOURCE }).execute();

    expect(await processPendingFxOrders({ db, now: () => T_11_15_00, log: silentLog, publish: noPublish })).toEqual({ filled: 0, expired: 1, pending: 0 });
    const lateRow = await db.selectFrom("fx_orders").select("status").where("id", "=", lateOrderId).executeTakeFirstOrThrow();
    expect(lateRow.status).toBe("expired");
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("FX worker — degenerate zero-output expiry", () => {
  it("expires degenerate tiny amount (amountTo <= 0) with a warning log and releases hold", async () => {
    const accountId = await createInternationalAccount("rf11-tiny", T_10_00);
    await grantCurrency({ accountId, currency: "JPY", amount: ONE_JPY, now: T_10_00, key: `grant-jpy:${accountId}` });
    const orderId = await seedPendingFxOrder({
      accountId,
      clientOrderId: "rf11-tiny-1",
      from: "JPY",
      to: "USD",
      amount: ONE_JPY,
      placedAt: T_10_07,
    });
    await db.insertInto("fx_rates").values({ pair: "USDJPY", ts: T_10_15, rate: RATE_USDJPY_150, source: TEST_SOURCE }).execute();

    const warn = vi.fn();
    expect(await processPendingFxOrders({ db, now: () => T_10_16, log: { ...silentLog, warn }, publish: noPublish })).toEqual({
      filled: 0,
      expired: 1,
      pending: 0,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    const row = await db.selectFrom("fx_orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(row.status).toBe("expired");
    expect((await readWallets(db, accountId)).find((wallet) => wallet.currency === "JPY")).toEqual({
      currency: "JPY",
      available: ONE_JPY,
      held: 0,
    });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("FX worker — concurrency & loop lifecycle", () => {
  it("two concurrent workers fill a pending FX order exactly once via FOR UPDATE SKIP LOCKED", async () => {
    const accountId = await createInternationalAccount("rf11-race", T_10_00);
    const orderId = await seedPendingFxOrder({
      accountId,
      clientOrderId: "rf11-race-1",
      from: "USD",
      to: "EUR",
      amount: EXCHANGE_USD_CENTS,
      placedAt: T_10_07,
    });
    await db.insertInto("fx_rates").values({ pair: "EURUSD", ts: T_10_15, rate: RATE_EURUSD_1_10, source: TEST_SOURCE }).execute();

    const [first, second] = await Promise.all([
      processPendingFxOrders({ db, now: () => T_10_16, log: silentLog, publish: noPublish }),
      processPendingFxOrders({ db: dbSecond, now: () => T_10_16, log: silentLog, publish: noPublish }),
    ]);

    expect(first.filled + second.filled).toBe(1);
    const fillJournals = await db
      .selectFrom("ledger_journals")
      .select("id")
      .where("kind", "=", "fx_fill")
      .where("ref_id", "=", orderId)
      .execute();
    expect(fillJournals).toHaveLength(1);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("FX worker — startFxLoop lifecycle", () => {
  it("startFxLoop fills pending orders and exits cleanly on AbortSignal", async () => {
    const accountId = await createInternationalAccount("rf11-loop", T_10_00);
    const orderId = await seedPendingFxOrder({
      accountId,
      clientOrderId: "rf11-loop-1",
      from: "USD",
      to: "EUR",
      amount: EXCHANGE_USD_CENTS,
      placedAt: T_10_07,
    });
    await db.insertInto("fx_rates").values({ pair: "EURUSD", ts: T_10_15, rate: RATE_EURUSD_1_10, source: TEST_SOURCE }).execute();

    const controller = new AbortController();
    const loopPromise = startFxLoop(
      { db, now: () => T_10_16, log: silentLog, publish: noPublish },
      { pollMs: LOOP_POLL_MS, signal: controller.signal },
    );

    await waitUntil(async () => {
      const row = await db.selectFrom("fx_orders").select("status").where("id", "=", orderId).executeTakeFirst();
      return row?.status === "filled";
    }, "fx loop to fill pending order");

    controller.abort();
    await loopPromise;
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("FX worker — realtime fx_order_changed after commit", () => {
  async function userIdOf(accountId: string): Promise<string> {
    const row = await db.selectFrom("paper_accounts").select("user_id").where("id", "=", accountId).executeTakeFirstOrThrow();
    return row.user_id!;
  }

  it("reports a filled and an expired order with the owner's user id, and nothing for a pending one", async () => {
    const accountId = await createInternationalAccount("rt-events", T_10_00);
    const userId = await userIdOf(accountId);
    const filledId = await seedPendingFxOrder({ accountId, clientOrderId: "rt-fill-1", from: "USD", to: "EUR", amount: EXCHANGE_USD_CENTS, placedAt: T_10_07 });
    const expiringId = await seedPendingFxOrder({ accountId, clientOrderId: "rt-exp-1", from: "USD", to: "JPY", amount: EXCHANGE_USD_CENTS, placedAt: T_10_05 });
    await db.insertInto("fx_rates").values({ pair: "EURUSD", ts: T_10_15, rate: RATE_EURUSD_1_10, source: TEST_SOURCE }).execute();
    const published: FxOrderSettled[] = [];
    const publish = async (event: FxOrderSettled): Promise<void> => {
      published.push(event);
    };

    await processPendingFxOrders({ db, now: () => T_10_16, log: silentLog, publish });
    expect(published).toEqual([{ userId, orderId: filledId, status: "filled" }]);

    await processPendingFxOrders({ db, now: () => T_11_10_00, log: silentLog, publish });
    expect(published).toEqual([
      { userId, orderId: filledId, status: "filled" },
      { userId, orderId: expiringId, status: "expired" },
    ]);
  });
});
