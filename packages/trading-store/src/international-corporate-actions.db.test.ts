import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { marketRulesSeedSchema, type WalletCurrency } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { buildRuleSet, openingPostings, type RuleSet, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyInternationalCorporateActions } from "./international-corporate-actions.js";
import { insertOrder, lockAccount, postJournal, readWallets, reconcileAccount } from "./index.js";
import { createVerifiedTestUser, deleteTestInstruments, deleteTestUsers, TEST_DATABASE_URL } from "./test-support.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const seed = marketRulesSeedSchema.parse(
  JSON.parse(readFileSync(resolve(HERE, "../../contracts/market-rules/seed.json"), "utf8")),
);
const rules = async (tradingDate: string): Promise<RuleSet> => buildRuleSet(seed, tradingDate);

const DOMAIN = "ts-eu-jp-ca.example";
const PREFIX = "WEJC";
const SEED_DATE = "2031-03-03";
const EX_DATE = "2031-03-10";
const FALLBACK_PAY_DATE = "2031-03-17"; // CORPORATE_INTL: ex-date + 7 calendar days
const DAY_BEFORE_PAY = "2031-03-16";
const PREVIOUS_DAY = "2031-03-07";
const NOW = new Date("2031-03-10T18:00:00.000Z");
const INITIAL_USD = 1_000_000;
const SPLIT_SYM = `${PREFIX}A.DE`;
const TSE_SYM = `${PREFIX}T.T`;
const LSE_DIV_SYM = `${PREFIX}D.L`;
const LSE_SPLIT_SYM = `${PREFIX}S.L`;
/** A real symbol: its USD quote comes from the registry, not from the prefix. */
const LSE_USD_SYM = "CPG.L";
const CENT_RATE = 2_550; // 25.5 cents per share, x 100
const CENTS_PAID = 178; // floor(7 x 2550 / 100) = floor(178.5)
const USD_PREVIOUS_CLOSE = 3_633;
const USD_FRACTION_CENTS = 1_817; // half a share at 36.33 $ = 1816.5 cents, half-up
const RATE_SCALE = 2;
const AVG_COST = 10_000;
const HOLDING = 10;
const SELL_QTY = 4;
const TSE_HOLDING = 100;
const YEN_RATE = 5_000; // 50 yen per share, x 100
const YEN_PAID = 5_000;
const LSE_HOLDING = 7;
const PENCE_RATE = 1_050; // 10.5 p per share, x 100
const PENCE_PAID = 73; // floor(7 x 1050 / 100) = floor(73.5)
const LSE_SPLIT_HOLDING = 3;
const LSE_PREVIOUS_CLOSE = 123_450; // 1 234,50 p in hundredths of a penny
const LSE_FRACTION_PENCE = 617; // half a share at 1 234,50 p = 617.25 p, half-up
const TWO = 2;
const THREE = 3;

const db = createDb(TEST_DATABASE_URL);

const INSTRUMENTS = [
  { symbol: SPLIT_SYM, exchange: "XETRA", market: "xetra", currency: "EUR", price_scale: 2 },
  { symbol: TSE_SYM, exchange: "TSE", market: "tse", currency: "JPY", price_scale: 1 },
  { symbol: LSE_DIV_SYM, exchange: "LSE", market: "lse", currency: "GBP", price_scale: 2 },
  { symbol: LSE_SPLIT_SYM, exchange: "LSE", market: "lse", currency: "GBP", price_scale: 2 },
  { symbol: LSE_USD_SYM, exchange: "LSE", market: "lse", currency: "USD", price_scale: 2 },
] as const;

async function cleanInstruments(): Promise<void> {
  await db.deleteFrom("ohlcv_1d").where("symbol", "like", `${PREFIX}%`).execute();
  await db.deleteFrom("ohlcv_1d").where("symbol", "=", LSE_USD_SYM).execute();
  await deleteTestInstruments(db, PREFIX);
  await deleteTestInstruments(db, LSE_USD_SYM);
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await cleanInstruments();
  for (const instrument of INSTRUMENTS) {
    await db.insertInto("instruments").values({ ...instrument, kind: "stock" }).execute();
  }
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await cleanInstruments();
  await closeDb(db);
});

async function openAccount(name: string): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  return db.transaction().execute(async (trx) => {
    const { id } = await trx
      .insertInto("paper_accounts")
      .values({ user_id: userId, kind: "international", initial_cash: INITIAL_USD })
      .returning("id")
      .executeTakeFirstOrThrow();
    await postJournal(trx, {
      accountId: id, kind: "account_open", refType: "account", refId: id, tradingDate: SEED_DATE,
      occurredAt: NOW, idempotencyKey: `open:${id}`,
      postings: openingPostings({ accountId: id, initialCash: INITIAL_USD, cashUnit: "USD" }),
    });
    return id;
  });
}

async function giveShares(input: { readonly accountId: string; readonly symbol: string; readonly qty: number }): Promise<void> {
  const { accountId, symbol, qty } = input;
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    await postJournal(trx, {
      accountId, kind: "order_fill", refType: "account", refId: accountId, tradingDate: SEED_DATE,
      occurredAt: NOW, idempotencyKey: `shares-${symbol}:${accountId}`,
      postings: [
        { accountId, bucket: "sec.available", unit: symbol, amount: qty, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: symbol, amount: -qty, availableOn: null },
      ],
    });
  });
  await db.updateTable("positions").set({ avg_cost: AVG_COST })
    .where("account_id", "=", accountId).where("symbol", "=", symbol).execute();
}

async function placeSellOrder(input: { readonly accountId: string; readonly symbol: string }): Promise<void> {
  const { accountId, symbol } = input;
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    const order = await insertOrder(trx, {
      account_id: accountId, client_order_id: "wejc-sell-1", symbol, market: "XETRA", type: "LO",
      side: "sell", qty: SELL_QTY, limit_price: AVG_COST, hold_price: null, held_cash_remaining: 0,
      request_fingerprint: "wejc-sell-1", placed_at: NOW, eligible_from: NOW, trading_date: SEED_DATE,
    });
    await postJournal(trx, {
      accountId, kind: "order_hold", refType: "order", refId: order.id, tradingDate: SEED_DATE,
      occurredAt: NOW, idempotencyKey: `hold:${order.id}`,
      postings: [
        { accountId, bucket: "sec.available", unit: symbol, amount: -SELL_QTY, availableOn: null },
        { accountId, bucket: "sec.held", unit: symbol, amount: SELL_QTY, availableOn: null },
      ],
    });
  });
}

async function addAction(row: {
  readonly symbol: string;
  readonly kind: "split" | "cash_dividend";
  readonly ratio?: readonly [number, number];
  readonly rate?: number;
}): Promise<void> {
  await db.insertInto("corporate_actions").values({
    symbol: row.symbol, kind: row.kind, ex_date: EX_DATE, status: "single_source", source: "yahoo",
    ratio_numerator: row.ratio?.[0] ?? null, ratio_denominator: row.ratio?.[1] ?? null,
    cash_per_share: row.rate ?? null, cash_per_share_scale: row.rate === undefined ? 0 : RATE_SCALE,
    payment_date: null,
  }).execute();
}

async function walletAvailable(accountId: string, currency: WalletCurrency): Promise<number> {
  return (await readWallets(db, accountId)).find((wallet) => wallet.currency === currency)?.available ?? 0;
}

async function position(accountId: string, symbol: string) {
  return db.selectFrom("positions").select(["qty_available", "qty_held", "avg_cost"])
    .where("account_id", "=", accountId).where("symbol", "=", symbol).executeTakeFirstOrThrow();
}

const run = (market: "xetra" | "lse" | "tse", tradingDate: string) =>
  applyInternationalCorporateActions(db, { market, tradingDate, now: NOW, rules });

describe("XETRA split (BR-194)", () => {
  it("cancels the symbol's pending order, then doubles the quantity and halves the cost (2:1)", async () => {
    const accountId = await openAccount("xetra-split");
    await giveShares({ accountId, symbol: SPLIT_SYM, qty: HOLDING });
    await placeSellOrder({ accountId, symbol: SPLIT_SYM });
    await addAction({ symbol: SPLIT_SYM, kind: "split", ratio: [TWO, 1] });

    const result = await run("xetra", EX_DATE);

    expect(result).toMatchObject({ actionsApplied: 1, actionsFailed: [] });
    expect(result.cancelledOrders).toHaveLength(1);
    expect(await position(accountId, SPLIT_SYM)).toEqual({ qty_available: HOLDING * TWO, qty_held: 0, avg_cost: AVG_COST / TWO });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("TSE and LSE dividends in the market's wallet (BR-195)", () => {
  it("pays 50 yen x 100 shares into the JPY wallet on the CORPORATE_INTL fallback date, not before", async () => {
    const accountId = await openAccount("tse-dividend");
    await giveShares({ accountId, symbol: TSE_SYM, qty: TSE_HOLDING });
    await addAction({ symbol: TSE_SYM, kind: "cash_dividend", rate: YEN_RATE });

    expect(await run("tse", DAY_BEFORE_PAY)).toMatchObject({ actionsApplied: 0, actionsWaiting: 1 });
    expect(await run("tse", FALLBACK_PAY_DATE)).toMatchObject({ actionsApplied: 1, journalsPosted: 1 });
    expect(await walletAvailable(accountId, "JPY")).toBe(YEN_PAID);
    expect(await walletAvailable(accountId, "USD")).toBe(INITIAL_USD);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("pays floor(7 x 10.5 p) = 73 p into the GBP wallet; a TSE run leaves the LSE action alone", async () => {
    const accountId = await openAccount("lse-dividend");
    await giveShares({ accountId, symbol: LSE_DIV_SYM, qty: LSE_HOLDING });
    await addAction({ symbol: LSE_DIV_SYM, kind: "cash_dividend", rate: PENCE_RATE });

    await run("tse", FALLBACK_PAY_DATE);
    expect(await walletAvailable(accountId, "GBP")).toBe(0);
    await run("lse", FALLBACK_PAY_DATE);
    expect(await walletAvailable(accountId, "GBP")).toBe(PENCE_PAID);
  });
});

describe("LSE split cash in pence (BR-194, D3)", () => {
  it("pays the fractional share at the previous close divided down to pence (3:2 on 3 shares)", async () => {
    const accountId = await openAccount("lse-split");
    await giveShares({ accountId, symbol: LSE_SPLIT_SYM, qty: LSE_SPLIT_HOLDING });
    await db.insertInto("ohlcv_1d").values({
      symbol: LSE_SPLIT_SYM, date: PREVIOUS_DAY, open: LSE_PREVIOUS_CLOSE, high: LSE_PREVIOUS_CLOSE,
      low: LSE_PREVIOUS_CLOSE, close: LSE_PREVIOUS_CLOSE, volume: 1, source: "yahoo",
    }).execute();
    await addAction({ symbol: LSE_SPLIT_SYM, kind: "split", ratio: [THREE, TWO] });

    expect(await run("lse", EX_DATE)).toMatchObject({ actionsApplied: 1, actionsFailed: [] });
    expect((await position(accountId, LSE_SPLIT_SYM)).qty_available).toBe(LSE_SPLIT_HOLDING + 1);
    expect(await walletAvailable(accountId, "GBP")).toBe(LSE_FRACTION_PENCE);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("LSE line that trades in USD (BR-172, BR-194, BR-195)", () => {
  it("pays dividend and split cash into the USD wallet, at cents per share", async () => {
    const accountId = await openAccount("lse-usd");
    await giveShares({ accountId, symbol: LSE_USD_SYM, qty: LSE_HOLDING });
    await addAction({ symbol: LSE_USD_SYM, kind: "cash_dividend", rate: CENT_RATE });
    expect(await run("lse", FALLBACK_PAY_DATE)).toMatchObject({ actionsApplied: 1, actionsFailed: [] });
    expect(await walletAvailable(accountId, "USD")).toBe(INITIAL_USD + CENTS_PAID);

    await db.insertInto("ohlcv_1d").values({
      symbol: LSE_USD_SYM, date: PREVIOUS_DAY, open: USD_PREVIOUS_CLOSE, high: USD_PREVIOUS_CLOSE,
      low: USD_PREVIOUS_CLOSE, close: USD_PREVIOUS_CLOSE, volume: 1, source: "yahoo",
    }).execute();
    await addAction({ symbol: LSE_USD_SYM, kind: "split", ratio: [THREE, TWO] });
    expect(await run("lse", EX_DATE)).toMatchObject({ actionsApplied: 1, actionsFailed: [] });
    expect(await walletAvailable(accountId, "USD")).toBe(INITIAL_USD + CENTS_PAID + USD_FRACTION_CENTS);
    expect(await walletAvailable(accountId, "GBP")).toBe(0);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});
