import type { WalletCurrency } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import { cashDividendPostings, openingPostings, type PostingDraft } from "@gemtrade/trading-core";
import type { Transaction } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lockAccount, readBalances } from "./accounts.js";
import { postJournal } from "./journal.js";
import { insertOrder } from "./orders.js";
import { reconcileAccount } from "./reconcile.js";
import { createVerifiedTestUser, deleteTestUsers, TEST_DATABASE_URL } from "./test-support.js";
import { readWallets } from "./wallets.js";

const DOMAIN = "s15-wallets.example";
const SYMBOL = "S15WALLET.US";
const DATE = "2030-01-07";
const NOW = new Date("2030-01-07T16:30:00Z");
const INITIAL = 10_000_000;
const PRICE = 33_865;
const DIVIDEND = 8_000;
const EUR_HOLD = 700;
const USD_HOLD = 2_500;
const db = createDb(TEST_DATABASE_URL);

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await db.insertInto("instruments").values({
    symbol: SYMBOL, exchange: "NASDAQ", kind: "stock", market: "us", currency: "USD", price_scale: 2,
  }).onConflict((conflict) => conflict.column("symbol").doNothing()).execute();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("instruments").where("symbol", "=", SYMBOL).execute();
  await closeDb(db);
});

async function openWallets(name: string): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  return db.transaction().execute(async (trx) => {
    const { id } = await trx.insertInto("paper_accounts")
      .values({ user_id: userId, kind: "international", initial_cash: INITIAL })
      .returning("id").executeTakeFirstOrThrow();
    const journal = {
      accountId: id, kind: "account_open", refType: "account", refId: id, tradingDate: DATE,
      occurredAt: NOW, idempotencyKey: `open:${id}`,
      postings: openingPostings({ accountId: id, initialCash: INITIAL, cashUnit: "USD" }),
    } as const;
    expect(await postJournal(trx, journal)).toBe(true);
    expect(await postJournal(trx, journal)).toBe(false);
    return id;
  });
}

function hold(accountId: string, unit: WalletCurrency, amount: number): PostingDraft[] {
  return [
    { accountId, bucket: "cash.available", unit, amount: -amount, availableOn: null },
    { accountId, bucket: "cash.held", unit, amount, availableOn: null },
  ];
}

async function holdFx(
  trx: Transaction<DB>,
  accountId: string,
  input: { readonly from: WalletCurrency; readonly amount: number },
): Promise<void> {
  const { id } = await trx.insertInto("fx_orders").values({
    account_id: accountId, client_order_id: `fx-${input.from}`, from_currency: input.from,
    to_currency: "JPY", amount_from: input.amount, placed_at: NOW,
  }).returning("id").executeTakeFirstOrThrow();
  await postJournal(trx, {
    accountId, kind: "fx_hold", refType: "fx_order", refId: id, tradingDate: DATE,
    occurredAt: NOW, idempotencyKey: `hold:${id}`, postings: hold(accountId, input.from, input.amount),
  });
}

async function reserveCash(accountId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    await postJournal(trx, {
      accountId, kind: "corporate_action", refType: "corporate_action", refId: "test-eur", tradingDate: DATE,
      occurredAt: NOW, idempotencyKey: `dividend:${accountId}`,
      postings: cashDividendPostings({ accountId, amount: DIVIDEND, cashUnit: "EUR" }),
    });
    const order = await insertOrder(trx, {
      account_id: accountId, client_order_id: "buy-us", symbol: SYMBOL, market: "NASDAQ", type: "LO", side: "buy",
      qty: 1, limit_price: PRICE, hold_price: PRICE, held_cash_remaining: PRICE,
      request_fingerprint: "buy-us", placed_at: NOW, eligible_from: NOW, trading_date: DATE,
    });
    await postJournal(trx, {
      accountId, kind: "order_hold", refType: "order", refId: order.id, tradingDate: DATE,
      occurredAt: NOW, idempotencyKey: `hold:${order.id}`, postings: hold(accountId, "USD", PRICE),
    });
    await holdFx(trx, accountId, { from: "EUR", amount: EUR_HOLD });
    await holdFx(trx, accountId, { from: "USD", amount: USD_HOLD });
    await trx.insertInto("fx_orders").values({
      account_id: accountId, client_order_id: "cancelled", from_currency: "EUR",
      to_currency: "GBP", amount_from: EUR_HOLD, placed_at: NOW, status: "cancelled",
    }).execute();
  });
}

describe("wallet projections (BR-191)", () => {
  it("keeps four wallets independent and reconciles pending FX and US buys in one snapshot", async () => {
    const accountId = await openWallets("mixed");
    await reserveCash(accountId);
    const availableUsd = INITIAL - PRICE - USD_HOLD;
    expect(await readWallets(db, accountId)).toEqual([
      { currency: "USD", available: availableUsd, held: PRICE + USD_HOLD },
      { currency: "EUR", available: DIVIDEND - EUR_HOLD, held: EUR_HOLD },
      { currency: "GBP", available: 0, held: 0 },
      { currency: "JPY", available: 0, held: 0 },
    ]);
    const balances = await db.transaction().execute((trx) =>
      readBalances(trx, { accountId, symbol: SYMBOL, cashUnit: "USD" }),
    );
    expect(balances).toEqual({ cashAvailable: availableUsd, positionAvailable: 0 });
    expect(await db.selectFrom("cash_balances").selectAll().where("account_id", "=", accountId).execute()).toEqual([]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("reports the exact wallet with a wrong cash projection or orphan FX hold", async () => {
    const accountId = await openWallets("drift");
    await reserveCash(accountId);
    await db.updateTable("wallet_balances").set({ available: 1 })
      .where("account_id", "=", accountId).where("currency", "=", "EUR").execute();
    await db.updateTable("fx_orders").set({ status: "expired" })
      .where("account_id", "=", accountId).where("from_currency", "=", "USD").execute();
    expect(await reconcileAccount(db, accountId)).toEqual([
      { bucket: "cash.available", unit: "EUR", ledger: DIVIDEND - EUR_HOLD, projection: 1 },
      { bucket: "orders.held_cash", unit: "USD", ledger: PRICE + USD_HOLD, projection: PRICE },
    ]);
  });

  it("rolls back an overdrawn FX hold even with funds in another wallet", async () => {
    const accountId = await openWallets("overdraw");
    await expect(db.transaction().execute(async (trx) => {
      await lockAccount(trx, accountId);
      await holdFx(trx, accountId, { from: "EUR", amount: 1 });
    })).rejects.toThrow(/check constraint/);
    expect(await db.selectFrom("fx_orders").select("id").where("account_id", "=", accountId).execute()).toEqual([]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});
