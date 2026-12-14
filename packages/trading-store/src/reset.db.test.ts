import { BASE_INITIAL_CASH, INTERNATIONAL_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { basePolicy, internationalPolicy, orderRequestFingerprint, SYSTEM_ACCOUNT_ID, tradingDateOf } from "@gemtrade/trading-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  AccountInternationalExists,
  AccountNotResettable,
  AccountResetTooSoon,
  ensurePersonalAccounts,
  insertConditionalOrders,
  insertOrder,
  loadPriceLimits,
  loadRuleSet,
  loadTradableInstrument,
  lockAccount,
  openInternationalAccount,
  postJournal,
  readBalances,
  readWallets,
  reconcileAccount,
  RESET_COOLDOWN_MS,
  resetAccount,
} from "./index.js";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const DOMAIN = "ts-reset.example";
const PREFIX = "S6R";
const SYMBOL = `${PREFIX}1`;
const TRADE_DATE = "2030-01-07";
const NOW = new Date("2030-01-07T03:00:00.000Z");
const T0 = new Date("2030-01-08T03:00:00.000Z");
const BUY_PRICE = 44_500;
const BUY_QTY = 100;
const REF_PRICE = 45_000;
const CEIL_PRICE = 48_150;
const FLOOR_PRICE = 41_850;
const PERIOD_2 = 2;
const PERIOD_3 = 3;

const db = createDb(TEST_DATABASE_URL);

function addMs(date: Date, deltaMs: number): Date {
  return new Date(date.getTime() + deltaMs);
}

async function cash(accountId: string): Promise<{ available: number; held: number }> {
  return db
    .selectFrom("cash_balances")
    .select(["available", "held"])
    .where("account_id", "=", accountId)
    .executeTakeFirstOrThrow();
}

async function accountRow(accountId: string) {
  return db
    .selectFrom("paper_accounts")
    .select(["status", "closed_at", "period_no"])
    .where("id", "=", accountId)
    .executeTakeFirstOrThrow();
}

async function placeBuyOrder(accountId: string, clientOrderId: string): Promise<string> {
  const instrument = (await loadTradableInstrument(db, SYMBOL))!;
  const rules = await loadRuleSet(db, TRADE_DATE);
  const limits = (await loadPriceLimits(db, { tradingDate: TRADE_DATE, instrument, rules }))!;
  const draft = { side: "buy" as const, type: "LO" as const, quantity: BUY_QTY, limitPrice: BUY_PRICE };
  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    const balances = await readBalances(trx, { accountId, symbol: SYMBOL });
    const check = basePolicy.checkOrder({ draft, instrument, phase: "CONT", limits, rules, balances });
    if (!check.ok) throw new Error(check.detail);
    const order = await insertOrder(trx, {
      account_id: accountId,
      client_order_id: clientOrderId,
      symbol: SYMBOL,
      market: "HOSE",
      side: "buy",
      type: "LO",
      qty: BUY_QTY,
      limit_price: BUY_PRICE,
      hold_price: check.holdPrice,
      held_cash_remaining: check.holdCash,
      request_fingerprint: orderRequestFingerprint({ symbol: SYMBOL, ...draft }),
      placed_at: NOW,
      eligible_from: NOW,
      trading_date: TRADE_DATE,
    });
    await postJournal(trx, {
      accountId,
      kind: "order_hold",
      refType: "order",
      refId: order.id,
      tradingDate: tradingDateOf(NOW),
      occurredAt: NOW,
      idempotencyKey: `hold:${order.id}`,
      postings: basePolicy.holdPostings({
        accountId,
        symbol: SYMBOL,
        side: "buy",
        quantity: BUY_QTY,
        holdCash: check.holdCash,
      }),
    });
    return order.id;
  });
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values({
      symbol: SYMBOL,
      trading_date: TRADE_DATE,
      ref: REF_PRICE,
      ceil: CEIL_PRICE,
      floor: FLOOR_PRICE,
      source: "dnse",
    })
    .execute();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("resetAccount", () => {
  it("reset cancels open orders, closes period 1 and opens period 2 with initial cash (BR-31)", async () => {
    const userId = await createVerifiedTestUser(db, `r1@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW });
    const orderId = await placeBuyOrder(base.id, "reset-buy-1");

    const { account, cancelledOrderIds } = await resetAccount(db, { accountId: base.id, now: NOW, wallNow: T0 });
    expect(account).toMatchObject({
      periodNo: PERIOD_2,
      status: "active",
      kind: "base",
      initialCash: BASE_INITIAL_CASH,
    });
    expect(cancelledOrderIds).toEqual([orderId]);
    expect(await accountRow(base.id)).toMatchObject({ status: "closed", closed_at: T0 });
    expect(await cash(base.id)).toEqual({ available: BASE_INITIAL_CASH, held: 0 });
    expect(await cash(account.id)).toEqual({ available: BASE_INITIAL_CASH, held: 0 });
    expect(await reconcileAccount(db, base.id)).toEqual([]);
  });

  it("a second reset before 7 days throws AccountResetTooSoon and 7 days later opens period 3", async () => {
    const userId = await createVerifiedTestUser(db, `r2@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW });
    const { account: p2 } = await resetAccount(db, { accountId: base.id, now: NOW, wallNow: T0 });

    await expect(
      resetAccount(db, { accountId: p2.id, now: NOW, wallNow: addMs(p2.createdAt, RESET_COOLDOWN_MS - 1) }),
    ).rejects.toMatchObject({
      name: AccountResetTooSoon.name,
      nextResetAt: addMs(p2.createdAt, RESET_COOLDOWN_MS),
    });

    const { account: p3 } = await resetAccount(db, {
      accountId: p2.id,
      now: NOW,
      wallNow: addMs(p2.createdAt, RESET_COOLDOWN_MS),
    });
    expect(p3.periodNo).toBe(PERIOD_3);
  });
});

describe("resetAccount conditional orders", () => {
  it("reset cancels the old account's active conditional orders with reason account_reset", async () => {
    const userId = await createVerifiedTestUser(db, `r-cond@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW });
    const [active] = await db.transaction().execute(async (trx) =>
      insertConditionalOrders(trx, [
        {
          account_id: base.id,
          client_request_id: "reset-cond-1",
          symbol: SYMBOL,
          kind: "stop_loss",
          trigger_price: 44_000,
          order_type: "MKT",
          qty: BUY_QTY,
          created_at: NOW,
          eligible_from: NOW,
          expires_on: "2030-02-28",
        },
      ]),
    );

    await resetAccount(db, { accountId: base.id, now: NOW, wallNow: T0 });

    const after = await db
      .selectFrom("conditional_orders")
      .select(["status", "cancel_reason"])
      .where("id", "=", active!.id)
      .executeTakeFirstOrThrow();
    expect(after).toEqual({ status: "cancelled", cancel_reason: "account_reset" });
  });
});

describe("resetAccount cooldown clock", () => {
  it("the new period starts at the reset's wall clock, so the cooldown is measured on one clock (review M1)", async () => {
    const userId = await createVerifiedTestUser(db, `r5@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW });
    const { account: p2 } = await resetAccount(db, { accountId: base.id, now: NOW, wallNow: T0 });

    expect(p2.createdAt).toEqual(T0);
    await expect(
      resetAccount(db, { accountId: p2.id, now: NOW, wallNow: addMs(T0, RESET_COOLDOWN_MS - 1) }),
    ).rejects.toBeInstanceOf(AccountResetTooSoon);
    await expect(
      resetAccount(db, { accountId: p2.id, now: NOW, wallNow: addMs(T0, RESET_COOLDOWN_MS) }),
    ).resolves.toMatchObject({ account: { periodNo: PERIOD_3 } });
  });
});

describe("resetAccount edge cases", () => {
  it("resetting a closed account throws AccountNotResettable", async () => {
    const userId = await createVerifiedTestUser(db, `r3@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW });
    await resetAccount(db, { accountId: base.id, now: NOW, wallNow: T0 });
    await expect(resetAccount(db, { accountId: base.id, now: NOW, wallNow: T0 })).rejects.toBeInstanceOf(
      AccountNotResettable,
    );
  });

  it("reset racing ensurePersonalAccounts leaves exactly one active base account", async () => {
    const userId = await createVerifiedTestUser(db, `r4@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW });
    await Promise.all([
      resetAccount(db, { accountId: base.id, now: NOW, wallNow: T0 }),
      ensurePersonalAccounts(db, { userId, now: NOW }),
    ]);
    const active = await db
      .selectFrom("paper_accounts")
      .select("id")
      .where("user_id", "=", userId)
      .where("kind", "=", "base")
      .where("status", "=", "active")
      .execute();
    expect(active).toHaveLength(1);
  });

  it("resets a derivatives account to 500M and excludes competition accounts (review M9)", async () => {
    const userId = await createVerifiedTestUser(db, `r6@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: NOW });
    const { account: period2 } = await resetAccount(db, { accountId: derivatives.id, now: NOW, wallNow: T0 });
    expect(period2).toMatchObject({ kind: "derivatives", periodNo: PERIOD_2, initialCash: 500_000_000 });

    const season = await db
      .insertInto("seasons")
      .values({ name: "Reset Guard Test", starts_on: "2030-02-01", ends_on: "2030-03-01", account_kind: "base", initial_cash: BASE_INITIAL_CASH })
      .returning("id")
      .executeTakeFirstOrThrow();
    try {
      const comp = await db
        .insertInto("paper_accounts")
        .values({ user_id: userId, kind: "base", purpose: "competition", season_id: season.id, status: "active", period_no: 1, initial_cash: BASE_INITIAL_CASH, created_at: NOW })
        .returning("id")
        .executeTakeFirstOrThrow();
      await expect(resetAccount(db, { accountId: comp.id, now: NOW, wallNow: T0 })).rejects.toBeInstanceOf(AccountNotResettable);
    } finally {
      await db.deleteFrom("seasons").where("id", "=", season.id).execute();
    }
  });
});

async function seedPendingUsOrder(accountId: string, usSymbol: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    const order = await insertOrder(trx, {
      account_id: accountId,
      client_order_id: "intl-rst-1",
      symbol: usSymbol,
      market: "NASDAQ",
      side: "buy",
      type: "LO",
      qty: 2,
      limit_price: 20_000,
      hold_price: 20_000,
      held_cash_remaining: 40_000,
      request_fingerprint: "intl-rst-1",
      placed_at: NOW,
      eligible_from: NOW,
      trading_date: TRADE_DATE,
    });
    await postJournal(trx, {
      accountId,
      kind: "order_hold",
      refType: "order",
      refId: order.id,
      tradingDate: TRADE_DATE,
      occurredAt: NOW,
      idempotencyKey: `hold:${order.id}`,
      postings: internationalPolicy.holdPostings({ accountId, symbol: usSymbol, side: "buy", quantity: 2, holdCash: 40_000 }),
    });
  });
}

async function seedPendingFxOrder(accountId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    await postJournal(trx, {
      accountId,
      kind: "corporate_action",
      refType: "account",
      refId: accountId,
      tradingDate: TRADE_DATE,
      occurredAt: NOW,
      idempotencyKey: `eur-seed:${accountId}`,
      postings: [
        { accountId, bucket: "cash.available", unit: "EUR", amount: 5_000, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "EUR", amount: -5_000, availableOn: null },
      ],
    });
    const fx = await trx
      .insertInto("fx_orders")
      .values({ account_id: accountId, client_order_id: "intl-fx-1", from_currency: "EUR", to_currency: "USD", amount_from: 5_000, placed_at: NOW })
      .returning("id")
      .executeTakeFirstOrThrow();
    await postJournal(trx, {
      accountId,
      kind: "fx_hold",
      refType: "fx_order",
      refId: fx.id,
      tradingDate: TRADE_DATE,
      occurredAt: NOW,
      idempotencyKey: `fx_hold:${fx.id}`,
      postings: [
        { accountId, bucket: "cash.available", unit: "EUR", amount: -5_000, availableOn: null },
        { accountId, bucket: "cash.held", unit: "EUR", amount: 5_000, availableOn: null },
      ],
    });
  });
}

describe("resetAccount international (BR-193)", () => {
  it("opens and resets an international account: cancels pending US & FX orders and enforces 7-day cooldown", async () => {
    const userId = await createVerifiedTestUser(db, `r-intl@${DOMAIN}`);
    const usSymbol = `${PREFIX}US.US`;
    await db
      .insertInto("instruments")
      .values({ symbol: usSymbol, exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD" })
      .onConflict((oc) => oc.column("symbol").doNothing())
      .execute();

    const period1 = await openInternationalAccount(db, { userId, initialCash: INTERNATIONAL_INITIAL_CASH, now: NOW });
    await expect(
      openInternationalAccount(db, { userId, initialCash: INTERNATIONAL_INITIAL_CASH, now: NOW }),
    ).rejects.toBeInstanceOf(AccountInternationalExists);

    await seedPendingUsOrder(period1.id, usSymbol);
    await seedPendingFxOrder(period1.id);

    const { account: period2, cancelledOrderIds } = await resetAccount(db, { accountId: period1.id, now: NOW, wallNow: T0 });
    expect(cancelledOrderIds).toHaveLength(1);
    expect(period2).toMatchObject({ kind: "international", periodNo: PERIOD_2, initialCash: INTERNATIONAL_INITIAL_CASH });
    expect(await readWallets(db, period2.id)).toEqual([
      { currency: "USD", available: INTERNATIONAL_INITIAL_CASH, held: 0 },
      { currency: "EUR", available: 0, held: 0 },
      { currency: "GBP", available: 0, held: 0 },
      { currency: "JPY", available: 0, held: 0 },
    ]);
    expect(await reconcileAccount(db, period1.id)).toEqual([]);
    expect(await reconcileAccount(db, period2.id)).toEqual([]);
    await expect(
      resetAccount(db, { accountId: period2.id, now: NOW, wallNow: addMs(T0, RESET_COOLDOWN_MS - 1) }),
    ).rejects.toBeInstanceOf(AccountResetTooSoon);
  });
});
