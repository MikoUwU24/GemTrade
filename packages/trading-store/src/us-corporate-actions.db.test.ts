import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { buildRuleSet, openingPostings, type PostingDraft, type RuleSet, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyUsCorporateActions } from "./international-corporate-actions.js";
import { applyCorporateActions } from "./corporate-actions.js";
import { lockAccount, postJournal, reconcileAccount, readWallets, insertOrder } from "./index.js";
import { createVerifiedTestUser, deleteTestInstruments, deleteTestUsers, TEST_DATABASE_URL } from "./test-support.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const seed = marketRulesSeedSchema.parse(
  JSON.parse(readFileSync(resolve(HERE, "../../contracts/market-rules/seed.json"), "utf8")),
);
const rules = async (tradingDate: string): Promise<RuleSet> => buildRuleSet(seed, tradingDate);

const DOMAIN = "ts-us-ca.example";
const PREFIX = "S18";
const SEED_DATE = "2030-03-01";
const EX_DATE = "2030-03-11";
const PAY_DATE = "2030-03-18";
const NOW = new Date("2030-03-11T10:00:00.000Z");
const INITIAL_USD = 1_000_000;
const AVG_COST = 100_000;
const PREV_CLOSE = 12_753;
const FUTURE_CLOSE = 99_999;
const DIVIDEND_CENTS = 27;
const DIVIDEND_RATE_SCALE = 2;
const DIVIDEND_RATE_1E4 = 2675; // 0.2675 USD in 1/10,000 USD
const FLOORED_PAYOUT_CENTS = 80; // floor(3 x 2675 / 100) = floor(80.25)
const BUY_HOLD = 20_000;
const SELL_QTY = 1;
const THREE_SHARES = 3;
const ONE = 1;
const TWO = 2;
const THREE = 3;
const FOUR = 4;
const TEN = 10;
const TEN_TO_ONE: readonly [number, number] = [TEN, ONE];
const THREE_HALVES: readonly [number, number] = [THREE, TWO];
const FOUR_TO_ONE: readonly [number, number] = [FOUR, ONE];
const SPLIT_TEN_SHARES = 30;
const SPLIT_TEN_AVG_COST = 10_000;
const THREE_HALVES_SHARES = 4;
const THREE_HALVES_AVG_COST = 66_667;
const MIXED_AVG_COST = 77_778;
const MIXED_SHARES = 6;
const BOUGHT_AFTER = 2;
const REVERSE_ENTITLED = 15;
const REVERSE_SOLD = 12;
const REVERSE_SHORTFALL = -11;
const REVERSE_LEFT = 0;
const REVERSE_EX_CLOSE = 50_000;
const REVERSE_OWED = 550_000; // 11 missing shares x the ex-date close
const POOR_CASH_LEFT = 100_000;
const POOR_DEBITED = 106_377; // what is left plus the fractional cash posted in the same journal
const POOR_UNCOVERED = 443_623;
const TEN_TO_ONE_REVERSE: readonly [number, number] = [ONE, TEN];
const HALF_SHARE_CASH = 6_377;
const LOT_QTY = TWO;
const LOT_SPLIT_AVAILABLE = 6;
const NINE_FOLD_DELTA = 27;
const BUYER_QTY = 5;
const HOLDER_QTY = 100;
const FALLBACK_QTY = 10;
const DAY_BEFORE_PAYMENT = "2030-03-17";
const DAY_BEFORE_EX = "2030-03-08";
const LOT_AVAILABLE_ON = "2030-03-12";
const AVAILABLE = "sec.available";
const SYS_MARKET = "sys.market";
const CASH_DIVIDEND = "cash_dividend";
const USD = "USD";
const db = createDb(TEST_DATABASE_URL);

const SYM_TEN = `${PREFIX}X1.US`;
const SYM_FRACTION = `${PREFIX}X2.US`;
const SYM_LOT = `${PREFIX}X3.US`;
const SYM_NO_CLOSE = `${PREFIX}X4.US`;
const SYM_DIVIDEND = `${PREFIX}X5.US`;
const SYM_FALLBACK = `${PREFIX}X6.US`;
const SYM_EX_DATE_TRADES = `${PREFIX}X7.US`;
const SYM_MIXED = `${PREFIX}X8.US`;
const SYM_REVERSE = `${PREFIX}X9.US`;
const SYM_SOLD_ALL_FRACTION = `${PREFIX}XA.US`;
const SYM_SUB_CENT_RATE = `${PREFIX}XB.US`;
const SYM_NO_RULES = `${PREFIX}XC.US`;
const SYM_REVERSE_NO_CLOSE = `${PREFIX}XD.US`;
const NO_RULES_EX_DATE = "2030-03-04";

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  for (const symbol of [SYM_TEN, SYM_FRACTION, SYM_LOT, SYM_NO_CLOSE, SYM_DIVIDEND, SYM_FALLBACK, SYM_EX_DATE_TRADES, SYM_MIXED, SYM_REVERSE, SYM_SOLD_ALL_FRACTION, SYM_SUB_CENT_RATE, SYM_NO_RULES, SYM_REVERSE_NO_CLOSE]) {
    await db.insertInto("instruments").values({
      symbol, exchange: "NASDAQ", kind: "stock", market: "us", currency: USD, price_scale: 2,
    }).execute();
  }
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("ohlcv_1d").where("symbol", "like", `${PREFIX}%`).execute();
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

async function openAccount(name: string): Promise<{ accountId: string; userId: string }> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const accountId = await db.transaction().execute(async (trx) => {
    const { id } = await trx.insertInto("paper_accounts")
      .values({ user_id: userId, kind: "international", initial_cash: INITIAL_USD })
      .returning("id").executeTakeFirstOrThrow();
    await postJournal(trx, {
      accountId: id, kind: "account_open", refType: "account", refId: id, tradingDate: SEED_DATE,
      occurredAt: NOW, idempotencyKey: `open:${id}`,
      postings: openingPostings({ accountId: id, initialCash: INITIAL_USD, cashUnit: USD }),
    });
    return id;
  });
  return { accountId, userId };
}

async function post(input: {
  readonly accountId: string; readonly key: string; readonly postings: readonly PostingDraft[]; readonly tradingDate?: string;
}): Promise<void> {
  const { accountId, key, postings, tradingDate = SEED_DATE } = input;
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    await postJournal(trx, {
      accountId, kind: "order_fill", refType: "account", refId: accountId, tradingDate,
      occurredAt: NOW, idempotencyKey: `${key}:${accountId}`, postings,
    });
  });
}

async function giveShares(input: {
  readonly accountId: string; readonly symbol: string; readonly qty: number;
  readonly bucket: typeof AVAILABLE | "sec.pending"; readonly availableOn?: string; readonly tradingDate?: string;
}): Promise<void> {
  await post({
    accountId: input.accountId,
    key: `shares-${input.symbol}-${input.bucket}-${input.availableOn ?? "now"}-${input.tradingDate ?? SEED_DATE}`,
    postings: [
      { accountId: input.accountId, bucket: input.bucket, unit: input.symbol, amount: input.qty, availableOn: input.availableOn ?? null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: SYS_MARKET, unit: input.symbol, amount: -input.qty, availableOn: null },
    ],
    ...(input.tradingDate === undefined ? {} : { tradingDate: input.tradingDate }),
  });
  await db.updateTable("positions").set({ avg_cost: AVG_COST })
    .where("account_id", "=", input.accountId).where("symbol", "=", input.symbol).execute();
}

function holdPostings(input: {
  readonly accountId: string; readonly symbol: string; readonly side: "buy" | "sell"; readonly qty: number;
}): PostingDraft[] {
  return input.side === "buy"
    ? [
        { accountId: input.accountId, bucket: "cash.available", unit: USD, amount: -BUY_HOLD, availableOn: null },
        { accountId: input.accountId, bucket: "cash.held", unit: USD, amount: BUY_HOLD, availableOn: null },
      ]
    : [
        { accountId: input.accountId, bucket: AVAILABLE, unit: input.symbol, amount: -input.qty, availableOn: null },
        { accountId: input.accountId, bucket: "sec.held", unit: input.symbol, amount: input.qty, availableOn: null },
      ];
}

async function placeOrder(input: {
  readonly accountId: string; readonly symbol: string; readonly side: "buy" | "sell"; readonly qty: number; readonly id: string;
}): Promise<string> {
  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    const buy = input.side === "buy";
    const order = await insertOrder(trx, {
      account_id: input.accountId, client_order_id: input.id, symbol: input.symbol, market: "NASDAQ", type: "LO",
      side: input.side, qty: input.qty, limit_price: PREV_CLOSE, hold_price: buy ? PREV_CLOSE : null,
      held_cash_remaining: buy ? BUY_HOLD : 0, request_fingerprint: input.id, placed_at: NOW, eligible_from: NOW,
      trading_date: SEED_DATE,
    });
    await postJournal(trx, {
      accountId: input.accountId, kind: "order_hold", refType: "order", refId: order.id, tradingDate: SEED_DATE,
      occurredAt: NOW, idempotencyKey: `hold:${order.id}`, postings: holdPostings(input),
    });
    return order.id;
  });
}

async function sellEntitledSharesOnExDate(input: { readonly accountId: string; readonly symbol: string }): Promise<void> {
  const { accountId, symbol } = input;
  await giveShares({ accountId, symbol, qty: REVERSE_ENTITLED, bucket: AVAILABLE });
  await post({
    accountId,
    key: `sell-reverse-${symbol}`,
    tradingDate: EX_DATE,
    postings: [
      { accountId, bucket: AVAILABLE, unit: symbol, amount: -REVERSE_SOLD, availableOn: null },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: SYS_MARKET, unit: symbol, amount: REVERSE_SOLD, availableOn: null },
    ],
  });
}

async function seedClose(symbol: string, date: string, close: number): Promise<void> {
  await db.insertInto("ohlcv_1d").values({ symbol, date, open: close, high: close, low: close, close, volume: 1, source: "yahoo" })
    .onConflict((oc) => oc.columns(["symbol", "date"]).doUpdateSet({ close })).execute();
}

async function addAction(row: {
  readonly symbol: string; readonly kind: "split" | typeof CASH_DIVIDEND; readonly exDate?: string;
  readonly ratio?: readonly [number, number]; readonly cents?: number; readonly paymentDate?: string | null;
  readonly scale?: number;
}): Promise<void> {
  await db.insertInto("corporate_actions").values({
    symbol: row.symbol, kind: row.kind, ex_date: row.exDate ?? EX_DATE, status: "single_source", source: "yahoo",
    ratio_numerator: row.ratio?.[0] ?? null, ratio_denominator: row.ratio?.[1] ?? null,
    cash_per_share: row.cents ?? null, payment_date: row.paymentDate ?? null,
    ...(row.scale === undefined ? {} : { cash_per_share_scale: row.scale }),
  }).execute();
}

async function position(accountId: string, symbol: string) {
  return db.selectFrom("positions").select(["qty_available", "qty_held", "qty_pending", "avg_cost"])
    .where("account_id", "=", accountId).where("symbol", "=", symbol).executeTakeFirstOrThrow();
}

async function expectOrdersCancelledWithReleases(accountId: string): Promise<void> {
  const orders = await db.selectFrom("orders").select(["status", "held_cash_remaining"]).where("account_id", "=", accountId).execute();
  expect(orders.map((order) => [order.status, order.held_cash_remaining])).toEqual([["cancelled", 0], ["cancelled", 0]]);
  const releases = await db.selectFrom("ledger_journals").select("id").where("account_id", "=", accountId).where("kind", "=", "order_release").execute();
  expect(releases).toHaveLength(TWO);
}

const usdWallet = async (accountId: string) => (await readWallets(db, accountId))[0]!;
const run = (tradingDate: string) => applyUsCorporateActions(db, { tradingDate, now: NOW, rules });

describe("US split (RF15, BR-194)", () => {
  it("cancels pending orders with holds released, then scales 3 shares at 100,000 to 30 at 10,000 (10:1)", async () => {
    const symbol = SYM_TEN;
    const { accountId, userId } = await openAccount("split-ten");
    await giveShares({ accountId, symbol, qty: THREE_SHARES, bucket: AVAILABLE });
    const buyId = await placeOrder({ accountId, symbol, side: "buy", qty: ONE, id: "buy-1" });
    const sellId = await placeOrder({ accountId, symbol, side: "sell", qty: SELL_QTY, id: "sell-1" });
    await addAction({ symbol, kind: "split", ratio: TEN_TO_ONE });

    const first = await run(EX_DATE);

    expect(first.actionsApplied).toBe(1);
    expect(first.cancelledOrders).toEqual(expect.arrayContaining([{ orderId: buyId, userId }, { orderId: sellId, userId }]));
    await expectOrdersCancelledWithReleases(accountId);
    expect(await position(accountId, symbol)).toEqual({ qty_available: SPLIT_TEN_SHARES, qty_held: 0, qty_pending: 0, avg_cost: SPLIT_TEN_AVG_COST });
    expect(await usdWallet(accountId)).toEqual({ currency: USD, available: INITIAL_USD, held: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);

    const second = await run(EX_DATE);
    expect(second).toMatchObject({ actionsApplied: 0, journalsPosted: 0, cancelledOrders: [] });
    expect((await position(accountId, symbol)).qty_available).toBe(SPLIT_TEN_SHARES);
  });

  it("3:2 on 3 shares gives 4 shares and pays the half share at the previous ohlcv_1d close in USD", async () => {
    const symbol = SYM_FRACTION;
    const { accountId } = await openAccount("split-frac");
    await giveShares({ accountId, symbol, qty: THREE_SHARES, bucket: AVAILABLE });
    await seedClose(symbol, DAY_BEFORE_EX, PREV_CLOSE);
    await seedClose(symbol, EX_DATE, FUTURE_CLOSE);
    await addAction({ symbol, kind: "split", ratio: THREE_HALVES });

    await run(EX_DATE);

    expect(await position(accountId, symbol)).toMatchObject({ qty_available: THREE_HALVES_SHARES, avg_cost: THREE_HALVES_AVG_COST });
    expect(await usdWallet(accountId)).toEqual({ currency: USD, available: INITIAL_USD + HALF_SHARE_CASH, held: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("credits the delta of a still-unsettled entitled lot to available and leaves the lot settleable", async () => {
    const symbol = SYM_LOT;
    const { accountId } = await openAccount("split-lot");
    await giveShares({ accountId, symbol, qty: LOT_QTY, bucket: "sec.pending", availableOn: LOT_AVAILABLE_ON });
    await addAction({ symbol, kind: "split", ratio: FOUR_TO_ONE });

    await run(EX_DATE);

    expect(await position(accountId, symbol)).toMatchObject({ qty_available: LOT_SPLIT_AVAILABLE, qty_pending: LOT_QTY });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

});

describe("US split entitlement (RF15, BR-194)", () => {
  it("pays the delta to a holder who sold on the ex-date and does not scale a buyer on the ex-date", async () => {
    const symbol = SYM_EX_DATE_TRADES;
    const seller = await openAccount("split-seller");
    const buyer = await openAccount("split-buyer");
    await giveShares({ accountId: seller.accountId, symbol, qty: THREE_SHARES, bucket: AVAILABLE });
    await giveShares({ accountId: buyer.accountId, symbol, qty: BUYER_QTY, bucket: AVAILABLE, tradingDate: EX_DATE });
    await post({
      accountId: seller.accountId,
      key: `sell-on-ex-${symbol}`,
      tradingDate: EX_DATE,
      postings: [
        { accountId: seller.accountId, bucket: AVAILABLE, unit: symbol, amount: -THREE_SHARES, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: SYS_MARKET, unit: symbol, amount: THREE_SHARES, availableOn: null },
      ],
    });
    await addAction({ symbol, kind: "split", ratio: TEN_TO_ONE });

    await run(EX_DATE);

    expect(await position(seller.accountId, symbol)).toMatchObject({ qty_available: NINE_FOLD_DELTA, avg_cost: SPLIT_TEN_AVG_COST });
    expect((await position(buyer.accountId, symbol)).qty_available).toBe(BUYER_QTY);
    expect(await reconcileAccount(db, seller.accountId)).toEqual([]);
    expect(await reconcileAccount(db, buyer.accountId)).toEqual([]);
  });
});

describe("US split cost basis (RF15)", () => {
  it("keeps the cost of shares bought before the apply and removes only the cashed-out fraction's cost", async () => {
    const symbol = SYM_MIXED;
    const { accountId } = await openAccount("split-mixed");
    await giveShares({ accountId, symbol, qty: THREE_SHARES, bucket: AVAILABLE });
    await giveShares({ accountId, symbol, qty: BOUGHT_AFTER, bucket: AVAILABLE, tradingDate: EX_DATE });
    await seedClose(symbol, DAY_BEFORE_EX, PREV_CLOSE);
    await addAction({ symbol, kind: "split", ratio: THREE_HALVES });

    await run(EX_DATE);

    expect(await position(accountId, symbol)).toMatchObject({ qty_available: MIXED_SHARES, avg_cost: MIXED_AVG_COST });
  });

});

describe("US split after the entitled shares were sold (RF15)", () => {
  it("keeps a positive average cost and marks the action applied when all entitled shares were sold (3:2)", async () => {
    const symbol = SYM_SOLD_ALL_FRACTION;
    const { accountId } = await openAccount("split-sold-all");
    await giveShares({ accountId, symbol, qty: THREE_SHARES, bucket: AVAILABLE });
    await post({
      accountId,
      key: `sell-all-${symbol}`,
      tradingDate: EX_DATE,
      postings: [
        { accountId, bucket: AVAILABLE, unit: symbol, amount: -THREE_SHARES, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: SYS_MARKET, unit: symbol, amount: THREE_SHARES, availableOn: null },
      ],
    });
    await seedClose(symbol, DAY_BEFORE_EX, PREV_CLOSE);
    await addAction({ symbol, kind: "split", ratio: THREE_HALVES });

    const result = await run(EX_DATE);

    expect(result.actionsFailed).toEqual([]);
    expect(await position(accountId, symbol)).toMatchObject({ qty_available: ONE, avg_cost: THREE_HALVES_AVG_COST });
    const row = await db.selectFrom("corporate_actions").select("applied_at").where("symbol", "=", symbol).executeTakeFirstOrThrow();
    expect(row.applied_at).not.toBeNull();
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

});

describe("US reverse-split shortfall clawback (BR-194)", () => {
  it("claws the reverse-split shortfall back in USD at the ex-date close, never below zero (BR-194)", async () => {
    const symbol = SYM_REVERSE;
    const rich = await openAccount("split-reverse");
    const poor = await openAccount("split-reverse-poor");
    for (const { accountId } of [rich, poor]) {
      await sellEntitledSharesOnExDate({ accountId, symbol });
    }
    await post({
      accountId: poor.accountId,
      key: "drain-poor",
      postings: [
        { accountId: poor.accountId, bucket: "cash.available", unit: USD, amount: POOR_CASH_LEFT - INITIAL_USD, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: SYS_MARKET, unit: USD, amount: INITIAL_USD - POOR_CASH_LEFT, availableOn: null },
      ],
    });
    await seedClose(symbol, DAY_BEFORE_EX, PREV_CLOSE);
    await seedClose(symbol, EX_DATE, REVERSE_EX_CLOSE);
    await addAction({ symbol, kind: "split", ratio: TEN_TO_ONE_REVERSE });

    const result = await run(EX_DATE);

    expect(result.shortfalls).toEqual(expect.arrayContaining([
      {
        actionId: expect.any(Number), symbol, accountId: rich.accountId, shortfall: REVERSE_SHORTFALL,
        clawback: { owed: REVERSE_OWED, debited: REVERSE_OWED, uncovered: 0 },
      },
      {
        actionId: expect.any(Number), symbol, accountId: poor.accountId, shortfall: REVERSE_SHORTFALL,
        clawback: { owed: REVERSE_OWED, debited: POOR_DEBITED, uncovered: POOR_UNCOVERED },
      },
    ]));
    expect((await position(rich.accountId, symbol)).qty_available).toBe(REVERSE_LEFT);
    expect((await usdWallet(rich.accountId)).available).toBe(INITIAL_USD + HALF_SHARE_CASH - REVERSE_OWED);
    expect((await usdWallet(poor.accountId)).available).toBe(0);
    expect(await reconcileAccount(db, rich.accountId)).toEqual([]);
    expect(await reconcileAccount(db, poor.accountId)).toEqual([]);
  });

  it("reports a shortfall it cannot price when the ex-date close is missing", async () => {
    const symbol = SYM_REVERSE_NO_CLOSE;
    const { accountId } = await openAccount("split-reverse-noclose");
    await sellEntitledSharesOnExDate({ accountId, symbol });
    await seedClose(symbol, DAY_BEFORE_EX, PREV_CLOSE);
    await addAction({ symbol, kind: "split", ratio: TEN_TO_ONE_REVERSE });

    const result = await run(EX_DATE);

    expect(result.shortfalls).toEqual([{ actionId: expect.any(Number), symbol, accountId, shortfall: REVERSE_SHORTFALL, clawback: null }]);
    expect((await usdWallet(accountId)).available).toBe(INITIAL_USD + HALF_SHARE_CASH);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("US split failure (RF15)", () => {
  it("leaves the action unapplied and reports it when a fractional share has no previous close", async () => {
    const symbol = SYM_NO_CLOSE;
    const { accountId } = await openAccount("split-noclose");
    await giveShares({ accountId, symbol, qty: THREE_SHARES, bucket: AVAILABLE });
    await addAction({ symbol, kind: "split", ratio: THREE_HALVES });

    const result = await run(EX_DATE);

    expect(result.actionsFailed).toEqual([expect.objectContaining({ symbol, reason: expect.stringMatching(/previous close/) })]);
    expect((await position(accountId, symbol)).qty_available).toBe(THREE_SHARES);
    const row = await db.selectFrom("corporate_actions").select("applied_at").where("symbol", "=", symbol).executeTakeFirstOrThrow();
    expect(row.applied_at).toBeNull();
  });
});

describe("US rule set missing for one ex-date (RF15)", () => {
  it("fails only that action instead of aborting the whole run", async () => {
    const { accountId } = await openAccount("no-rules");
    await giveShares({ accountId, symbol: SYM_NO_RULES, qty: THREE_SHARES, bucket: AVAILABLE });
    await addAction({ symbol: SYM_NO_RULES, kind: CASH_DIVIDEND, exDate: NO_RULES_EX_DATE, cents: DIVIDEND_CENTS, paymentDate: NO_RULES_EX_DATE });
    const rulesWithGap = async (tradingDate: string): Promise<RuleSet> => {
      if (tradingDate === NO_RULES_EX_DATE) throw new Error(`no CORPORATE_US rule set on ${tradingDate}`);
      return rules(tradingDate);
    };

    const result = await applyUsCorporateActions(db, { tradingDate: NO_RULES_EX_DATE, now: NOW, rules: rulesWithGap });

    expect(result.actionsFailed).toEqual([expect.objectContaining({ symbol: SYM_NO_RULES })]);
    expect((await usdWallet(accountId)).available).toBe(INITIAL_USD);
    await db.deleteFrom("corporate_actions").where("symbol", "=", SYM_NO_RULES).execute();
  });
});

describe("US cash dividend (BR-195)", () => {
  it("pays qty x 27 cents USD on the payment date with no tax, only to holders before the ex-date, once", async () => {
    const symbol = SYM_DIVIDEND;
    const holder = await openAccount("div-holder");
    const lateBuyer = await openAccount("div-late");
    await giveShares({ accountId: holder.accountId, symbol, qty: HOLDER_QTY, bucket: AVAILABLE });
    await giveShares({ accountId: lateBuyer.accountId, symbol, qty: HOLDER_QTY, bucket: AVAILABLE, tradingDate: EX_DATE });
    await addAction({ symbol, kind: CASH_DIVIDEND, cents: DIVIDEND_CENTS, paymentDate: PAY_DATE });

    const beforePayment = await run(DAY_BEFORE_PAYMENT);
    expect(beforePayment).toMatchObject({ actionsApplied: 0, actionsWaiting: 1 });
    expect((await usdWallet(holder.accountId)).available).toBe(INITIAL_USD);

    const paid = await run(PAY_DATE);
    expect(paid).toMatchObject({ actionsApplied: 1, journalsPosted: 1 });
    expect((await usdWallet(holder.accountId)).available).toBe(INITIAL_USD + HOLDER_QTY * DIVIDEND_CENTS);
    expect((await usdWallet(lateBuyer.accountId)).available).toBe(INITIAL_USD);
    expect(await db.selectFrom("cash_balances").select("account_id").where("account_id", "=", holder.accountId).execute()).toEqual([]);
    expect(await reconcileAccount(db, holder.accountId)).toEqual([]);

    expect(await run(PAY_DATE)).toMatchObject({ actionsApplied: 0, journalsPosted: 0 });
    expect((await usdWallet(holder.accountId)).available).toBe(INITIAL_USD + HOLDER_QTY * DIVIDEND_CENTS);
  });

  it("pays floor(qty x rate / 100) cents for a rate in 1/10,000 USD: 0.2675 x 3 shares is 80 cents, once (I5)", async () => {
    const symbol = SYM_SUB_CENT_RATE;
    const { accountId } = await openAccount("div-sub-cent");
    await giveShares({ accountId, symbol, qty: THREE_SHARES, bucket: AVAILABLE });
    await addAction({
      symbol, kind: CASH_DIVIDEND, cents: DIVIDEND_RATE_1E4, scale: DIVIDEND_RATE_SCALE, paymentDate: PAY_DATE,
    });

    expect(await run(PAY_DATE)).toMatchObject({ actionsApplied: 1, journalsPosted: 1 });
    expect((await usdWallet(accountId)).available).toBe(INITIAL_USD + FLOORED_PAYOUT_CENTS);
    expect(await run(PAY_DATE)).toMatchObject({ actionsApplied: 0, journalsPosted: 0 });
    expect((await usdWallet(accountId)).available).toBe(INITIAL_USD + FLOORED_PAYOUT_CENTS);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("falls back to ex-date plus 7 calendar days when payment_date is null", async () => {
    const symbol = SYM_FALLBACK;
    const { accountId } = await openAccount("div-fallback");
    await giveShares({ accountId, symbol, qty: FALLBACK_QTY, bucket: AVAILABLE });
    await addAction({ symbol, kind: CASH_DIVIDEND, cents: DIVIDEND_CENTS, paymentDate: null });

    await run(DAY_BEFORE_PAYMENT);
    expect((await usdWallet(accountId)).available).toBe(INITIAL_USD);
    await run(PAY_DATE);
    expect((await usdWallet(accountId)).available).toBe(INITIAL_USD + FALLBACK_QTY * DIVIDEND_CENTS);
  });
});

describe("VN path stays isolated", () => {
  it("VN applyCorporateActions does not claim US rows even when they are due", async () => {
    const symbol = SYM_TEN;
    await addAction({ symbol, kind: CASH_DIVIDEND, exDate: "2030-02-01", cents: 1, paymentDate: "2030-02-01" });
    await applyCorporateActions(db, { tradingDate: EX_DATE, now: NOW, rules });
    const row = await db.selectFrom("corporate_actions").select("applied_at").where("symbol", "=", symbol).where("kind", "=", CASH_DIVIDEND).executeTakeFirstOrThrow();
    expect(row.applied_at).toBeNull();
    await db.deleteFrom("corporate_actions").where("symbol", "=", symbol).where("kind", "=", CASH_DIVIDEND).execute();
  });
});

