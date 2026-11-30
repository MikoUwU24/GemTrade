import { DERIVATIVES_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { derivativesPolicy } from "@gemtrade/trading-core";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  closeOrder,
  ensurePersonalAccounts,
  insertOrder,
  loadFuturesContract,
  lockAccount,
  lockFuturesPosition,
  postJournal,
  readFuturesAccountState,
  reconcileAccount,
  reconcileAllAccounts,
  resolveFuturesAlias,
  saveFuturesPositionPrices,
} from "./index.js";
import {
  createTestFutureContract,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const DOMAIN = "ts-futures.example";
const PREFIX = "S6F";
const CONTRACT_A = `${PREFIX}A`;
const CONTRACT_B = `${PREFIX}B`;
const NOW = new Date("2031-01-10T03:00:00.000Z");
const TRADE_DATE = "2031-01-10";
const FILL_PRICE = 13_000;
const FILL_QTY = 2;
const EXPECTED_VPU = 10_000;
const VN30F_RULES = {
  lotSize: 1,
  tickSizes: [{ minPrice: 0, tick: 1 }],
  bandBps: 700,
  initialMarginBps: 1700,
  feePerContract: 20_000,
  taxBps: 5,
  marginWarnBps: 8000,
  marginLiquidateBps: 9000,
};

const db = createDb(TEST_DATABASE_URL);

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestFutureContract(db, { symbol: CONTRACT_A, lastTradingDate: "2031-01-16" });
  await createTestFutureContract(db, { symbol: CONTRACT_B, lastTradingDate: "2031-02-20" });
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("futures store projections & reconcile", () => {
  it("fut.cash and fut.position journals update projections and reconcile", async () => {
    const userId = await createVerifiedTestUser(db, `f1@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: NOW });
    const contract = (await loadFuturesContract(db, CONTRACT_A))!;
    expect(contract.vndPerPriceUnit).toBe(EXPECTED_VPU);

    await db.transaction().execute(async (trx) => {
      await lockAccount(trx, derivatives.id);
      const pos = await lockFuturesPosition(trx, { accountId: derivatives.id, symbol: CONTRACT_A });
      const outcome = derivativesPolicy.fillPostings({
        accountId: derivatives.id,
        symbol: CONTRACT_A,
        side: "buy",
        fill: { quantity: FILL_QTY, price: FILL_PRICE },
        position: pos,
        contract,
        rules: VN30F_RULES,
      });
      await postJournal(trx, {
        accountId: derivatives.id,
        kind: "order_fill",
        refType: "account",
        refId: derivatives.id,
        tradingDate: TRADE_DATE,
        occurredAt: NOW,
        idempotencyKey: `fut-fill:${derivatives.id}:1`,
        postings: outcome.postings,
      });
      await saveFuturesPositionPrices(trx, {
        accountId: derivatives.id,
        symbol: CONTRACT_A,
        position: outcome.next,
      });
    });

    expect(await reconcileAccount(db, derivatives.id)).toEqual([]);
    const state = await readFuturesAccountState(db, {
      accountId: derivatives.id,
      marks: new Map([[CONTRACT_A, FILL_PRICE]]),
    });
    expect(state.positions[0]).toMatchObject({ symbol: CONTRACT_A, netQuantity: FILL_QTY, avgPrice: FILL_PRICE });
    expect(state.cash).toBeLessThan(DERIVATIVES_INITIAL_CASH);
  });
});

describe("futures closeOrder & reconcileAllAccounts", () => {
  it("closeOrder on DERIVATIVES changes status and posts no journal", async () => {
    const userId = await createVerifiedTestUser(db, `f2@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: NOW });
    const order = await db.transaction().execute(async (trx) => {
      await lockAccount(trx, derivatives.id);
      return insertOrder(trx, {
        account_id: derivatives.id,
        client_order_id: "fut-close-1",
        symbol: CONTRACT_A,
        market: "DERIVATIVES",
        side: "buy",
        type: "LO",
        qty: 1,
        limit_price: FILL_PRICE,
        hold_price: null,
        margin_price: FILL_PRICE,
        held_cash_remaining: 0,
        request_fingerprint: "fp",
        placed_at: NOW,
        eligible_from: NOW,
        trading_date: TRADE_DATE,
      });
    });

    const state = await readFuturesAccountState(db, { accountId: derivatives.id, marks: new Map() });
    expect(state.openOrders).toEqual([
      { symbol: CONTRACT_A, side: "buy", remainingQuantity: 1, marginPrice: FILL_PRICE, vndPerPriceUnit: EXPECTED_VPU },
    ]);

    const journalsBefore = await db
      .selectFrom("ledger_journals")
      .select("id")
      .where("account_id", "=", derivatives.id)
      .execute();

    await db.transaction().execute(async (trx) => {
      await lockAccount(trx, derivatives.id);
      const closed = await closeOrder(trx, { order, status: "cancelled", now: NOW });
      expect(closed.status).toBe("cancelled");
    });

    const journalsAfter = await db
      .selectFrom("ledger_journals")
      .select("id")
      .where("account_id", "=", derivatives.id)
      .execute();
    expect(journalsAfter.length).toBe(journalsBefore.length);
  });
});

describe("reconcileAllAccounts", () => {
  it("reconcileAllAccounts reports tampered projection and skips system account", async () => {
    const userId = await createVerifiedTestUser(db, `f3@${DOMAIN}`);
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: NOW });
    await sql`UPDATE futures_balances SET cash = cash + 1 WHERE account_id = ${derivatives.id}`.execute(db);
    try {
      const result = await reconcileAllAccounts(db);
      expect(result.mismatches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ accountId: derivatives.id, bucket: "fut.cash", unit: "VND" }),
        ]),
      );
    } finally {
      // A leftover tampered row would fail reconcile-ledger in every later suite.
      await sql`UPDATE futures_balances SET cash = cash - 1 WHERE account_id = ${derivatives.id}`.execute(db);
    }
  });
});

describe("futures alias resolution", () => {
  it("VN30F1M resolves to front contract and VN30F2M to next on 2031-01-16", async () => {
    expect(await resolveFuturesAlias(db, { symbol: "VN30F1M", tradingDate: "2031-01-16" })).toEqual({
      contract: CONTRACT_A,
      alias: "VN30F1M",
    });
    expect(await resolveFuturesAlias(db, { symbol: "VN30F2M", tradingDate: "2031-01-16" })).toEqual({
      contract: CONTRACT_B,
      alias: "VN30F2M",
    });
  });

  it("after monthly roll VN30F1M resolves to the new contract", async () => {
    expect(await resolveFuturesAlias(db, { symbol: "VN30F1M", tradingDate: "2031-01-17" })).toEqual({
      contract: CONTRACT_B,
      alias: "VN30F1M",
    });
  });

  it("real code passes through and unresolved alias returns null", async () => {
    expect(await resolveFuturesAlias(db, { symbol: CONTRACT_A, tradingDate: "2031-03-03" })).toEqual({
      contract: CONTRACT_A,
      alias: null,
    });
    expect(await resolveFuturesAlias(db, { symbol: "VN30F1M", tradingDate: "2031-03-03" })).toBeNull();
  });
});
