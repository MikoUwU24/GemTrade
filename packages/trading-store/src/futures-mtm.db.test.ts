import { DERIVATIVES_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import { derivativesPolicy } from "@gemtrade/trading-core";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ensurePersonalAccounts,
  loadFuturesContract,
  loadRuleSet,
  lockAccount,
  lockFuturesPosition,
  markFuturesToMarket,
  postJournal,
  readFuturesAccountState,
  reconcileAccount,
  saveFuturesPositionPrices,
} from "./index.js";
import {
  createTestFutureContract,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const DOMAIN = "ts-futures-mtm.example";
const PREFIX = "S7M";
const CONTRACT_A = `${PREFIX}A`;
const CONTRACT_B = `${PREFIX}B`;
const TRADING_DATE = "2030-03-11";
const LAST_TRADING_DATE = "2030-03-21";
const NOW = new Date("2030-03-11T09:00:00.000Z");

const OPEN_PRICE = 13_000;
const CLOSE_HIGHER = 13_100;
const EXPECTED_LONG_CASH = 500_968_950;
const SHORT_QTY = 2;
const SHORT_LOSS = -2_000_000;
const INSOLVENT_LONG_QTY = 20;
const CRASH_CLOSE_PRICE = 10_000;
const SECOND_TRANSACTION = 2;

const db = createDb(TEST_DATABASE_URL);

async function openPosition(input: {
  readonly email: string;
  readonly symbol: string;
  readonly side: "buy" | "sell";
  readonly quantity: number;
  readonly price: number;
  readonly key: string;
}): Promise<{ readonly accountId: string; readonly cashAfterFill: number }> {
  const userId = await createVerifiedTestUser(db, input.email);
  const { derivatives } = await ensurePersonalAccounts(db, { userId, now: NOW });
  const contract = (await loadFuturesContract(db, input.symbol))!;
  const rules = (await loadRuleSet(db, TRADING_DATE)).futures;

  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, derivatives.id);
    const pos = await lockFuturesPosition(trx, { accountId: derivatives.id, symbol: input.symbol });
    const outcome = derivativesPolicy.fillPostings({
      accountId: derivatives.id,
      symbol: input.symbol,
      side: input.side,
      fill: { quantity: input.quantity, price: input.price },
      position: pos,
      contract,
      rules,
    });
    await postJournal(trx, {
      accountId: derivatives.id,
      kind: "order_fill",
      refType: "account",
      refId: derivatives.id,
      tradingDate: TRADING_DATE,
      occurredAt: NOW,
      idempotencyKey: input.key,
      postings: outcome.postings,
    });
    await saveFuturesPositionPrices(trx, {
      accountId: derivatives.id,
      symbol: input.symbol,
      position: outcome.next,
    });
  });

  const balance = await db
    .selectFrom("futures_balances")
    .select("cash")
    .where("account_id", "=", derivatives.id)
    .executeTakeFirstOrThrow();
  return { accountId: derivatives.id, cashAfterFill: balance.cash };
}

async function seedCloseBar(symbol: string, close: number): Promise<void> {
  await db
    .insertInto("ohlcv_1d")
    .values({
      symbol,
      date: TRADING_DATE,
      open: OPEN_PRICE,
      high: Math.max(OPEN_PRICE, close),
      low: Math.min(OPEN_PRICE, close),
      close,
      volume: 100,
      source: "ohlcv_1m",
    })
    .onConflict((oc) => oc.columns(["symbol", "date"]).doUpdateSet({ close }))
    .execute();
}

async function countMtmJournals(accountId: string): Promise<number> {
  const rows = await db
    .selectFrom("ledger_journals")
    .select("id")
    .where("account_id", "=", accountId)
    .where("kind", "=", "futures_mtm")
    .execute();
  return rows.length;
}

function failOnTransactionCall(target: Kysely<DB>, failAtCall: number): Kysely<DB> {
  let calls = 0;
  return new Proxy(target, {
    get(object, property) {
      if (property === "transaction") {
        return () => {
          calls += 1;
          if (calls === failAtCall) {
            return {
              execute: async () => {
                throw new Error("simulated crash on second account transaction");
              },
            };
          }
          return object.transaction();
        };
      }
      const value: unknown = Reflect.get(object, property, object);
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestFutureContract(db, { symbol: CONTRACT_A, lastTradingDate: LAST_TRADING_DATE });
  await createTestFutureContract(db, { symbol: CONTRACT_B, lastTradingDate: LAST_TRADING_DATE });
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("ohlcv_1d").where("symbol", "like", `${PREFIX}%`).execute();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("markFuturesToMarket", () => {
  it("long 1 at 1.300,0 closing 1.310,0 books +1.000.000 (AT-S7-01)", async () => {
    const { accountId } = await openPosition({
      email: `mtm-long@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      price: OPEN_PRICE,
      key: `mtm-open-long:${TRADING_DATE}`,
    });
    await seedCloseBar(CONTRACT_A, CLOSE_HIGHER);

    const run = await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });
    expect(run).toEqual({ accounts: 1, journals: 1, missingPrices: [] });

    const state = await readFuturesAccountState(db, { accountId, marks: new Map() });
    expect(state.cash).toBe(EXPECTED_LONG_CASH);
    expect(state.positions[0]).toMatchObject({
      symbol: CONTRACT_A,
      netQuantity: 1,
      lastSettlePrice: CLOSE_HIGHER,
    });
    expect(await countMtmJournals(accountId)).toBe(1);
  });

  it("rerun the same day books nothing", async () => {
    const { accountId } = await openPosition({
      email: `mtm-rerun@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      price: OPEN_PRICE,
      key: `mtm-open-rerun:${TRADING_DATE}`,
    });
    await seedCloseBar(CONTRACT_A, CLOSE_HIGHER);

    const first = await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });
    expect(first.journals).toBe(1);

    const second = await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });
    expect(second).toEqual({ accounts: 1, journals: 0, missingPrices: [] });

    const state = await readFuturesAccountState(db, { accountId, marks: new Map() });
    expect(state.cash).toBe(EXPECTED_LONG_CASH);
    expect(await countMtmJournals(accountId)).toBe(1);
  });
});

describe("markFuturesToMarket crash recovery & direction", () => {
  it("crash after the first account then rerun books each account once", async () => {
    const first = await openPosition({
      email: `mtm-crash1@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      price: OPEN_PRICE,
      key: `mtm-crash-1:${TRADING_DATE}`,
    });
    const second = await openPosition({
      email: `mtm-crash2@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      price: OPEN_PRICE,
      key: `mtm-crash-2:${TRADING_DATE}`,
    });
    await seedCloseBar(CONTRACT_A, CLOSE_HIGHER);

    const crashingDatabase = failOnTransactionCall(db, SECOND_TRANSACTION);
    await expect(
      markFuturesToMarket(crashingDatabase, { tradingDate: TRADING_DATE, now: NOW }),
    ).rejects.toThrow(/simulated crash/);

    const totalBeforeRerun =
      (await countMtmJournals(first.accountId)) + (await countMtmJournals(second.accountId));
    expect(totalBeforeRerun).toBe(1);

    const rerun = await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });
    expect(rerun).toEqual({ accounts: 2, journals: 1, missingPrices: [] });
    expect(await countMtmJournals(first.accountId)).toBe(1);
    expect(await countMtmJournals(second.accountId)).toBe(1);
  });

  it("short loses when the close rises", async () => {
    const { accountId, cashAfterFill } = await openPosition({
      email: `mtm-short@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "sell",
      quantity: SHORT_QTY,
      price: OPEN_PRICE,
      key: `mtm-open-short:${TRADING_DATE}`,
    });
    await seedCloseBar(CONTRACT_A, CLOSE_HIGHER);

    const run = await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });
    expect(run).toEqual({ accounts: 1, journals: 1, missingPrices: [] });

    const state = await readFuturesAccountState(db, { accountId, marks: new Map() });
    expect(state.cash).toBe(cashAfterFill + SHORT_LOSS);
    expect(state.positions[0]?.lastSettlePrice).toBe(CLOSE_HIGHER);
  });
});

describe("markFuturesToMarket partial, reconcile & insolvency", () => {
  it("missing close for one contract is partial and leaves it unsettled", async () => {
    const first = await openPosition({
      email: `mtm-part1@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      price: OPEN_PRICE,
      key: `mtm-part-1:${TRADING_DATE}`,
    });
    const second = await openPosition({
      email: `mtm-part2@${DOMAIN}`,
      symbol: CONTRACT_B,
      side: "buy",
      quantity: 1,
      price: OPEN_PRICE,
      key: `mtm-part-2:${TRADING_DATE}`,
    });
    await seedCloseBar(CONTRACT_A, CLOSE_HIGHER);

    const run = await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });
    expect(run).toEqual({ accounts: 1, journals: 1, missingPrices: [CONTRACT_B] });

    const stateA = await readFuturesAccountState(db, { accountId: first.accountId, marks: new Map() });
    const stateB = await readFuturesAccountState(db, { accountId: second.accountId, marks: new Map() });
    expect(stateA.positions[0]?.lastSettlePrice).toBe(CLOSE_HIGHER);
    expect(stateB.positions[0]?.lastSettlePrice).toBeNull();
    expect(stateB.cash).toBe(second.cashAfterFill);
  });

  it("reconcile passes after MTM", async () => {
    const { accountId } = await openPosition({
      email: `mtm-reconcile@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      price: OPEN_PRICE,
      key: `mtm-reconcile:${TRADING_DATE}`,
    });
    await seedCloseBar(CONTRACT_A, CLOSE_HIGHER);

    await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("markFuturesToMarket zero PnL & insolvency", () => {
  it("zero PnL inserts marker journal without postings, updates last_settle_price, and reconciles", async () => {
    const { accountId, cashAfterFill } = await openPosition({
      email: `mtm-zero@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      price: OPEN_PRICE,
      key: `mtm-zero:${TRADING_DATE}`,
    });
    await seedCloseBar(CONTRACT_A, OPEN_PRICE);

    const run = await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });
    expect(run).toEqual({ accounts: 1, journals: 1, missingPrices: [] });

    const state = await readFuturesAccountState(db, { accountId, marks: new Map() });
    expect(state.cash).toBe(cashAfterFill);
    expect(state.positions[0]?.lastSettlePrice).toBe(OPEN_PRICE);
    expect(await countMtmJournals(accountId)).toBe(1);
    expect(await reconcileAccount(db, accountId)).toEqual([]);

    const rerun = await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });
    expect(rerun).toEqual({ accounts: 1, journals: 0, missingPrices: [] });
  });

  it("freezes account when netAsset <= 0 after MTM (TD §1.1)", async () => {
    const { accountId } = await openPosition({
      email: `mtm-freeze@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: INSOLVENT_LONG_QTY,
      price: OPEN_PRICE,
      key: `mtm-freeze:${TRADING_DATE}`,
    });
    await seedCloseBar(CONTRACT_A, CRASH_CLOSE_PRICE);

    await markFuturesToMarket(db, { tradingDate: TRADING_DATE, now: NOW });

    const acct = await db
      .selectFrom("paper_accounts")
      .select("status")
      .where("id", "=", accountId)
      .executeTakeFirstOrThrow();
    expect(acct.status).toBe("frozen");
    const state = await readFuturesAccountState(db, { accountId, marks: new Map() });
    expect(state.cash).toBeLessThan(0);
    expect(state.cash).toBeLessThan(DERIVATIVES_INITIAL_CASH);
  });
});
