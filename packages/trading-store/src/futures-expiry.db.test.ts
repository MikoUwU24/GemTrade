import { closeDb, createDb, type DB } from "@gemtrade/db";
import { listNotifications } from "@gemtrade/notification-store";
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
  settleExpiredFutures,
} from "./index.js";
import {
  createTestFutureContract,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const DOMAIN = "ts-futures-expiry.example";
const PREFIX = "S7X";
const CONTRACT_A = `${PREFIX}A`;
const CONTRACT_B = `${PREFIX}B`;
const UNDERLYING_INDEX = "VN30";

const LAST_TRADING_DATE = "2031-01-16";
const RUN_DATE = "2031-01-17";
const MTM_NOW = new Date("2031-01-16T08:00:00.000Z");
const RUN_NOW = new Date("2031-01-17T01:00:00.000Z");

const OPEN_PRICE = 13_000;
const LAST_SETTLE_PRICE = 13_100;
const VN30_CLOSE_LAST_DAY = 131_234;
const VN30_CLOSE_RUN_DAY = 135_000;
const EXPECTED_SETTLE_PNL = 234_000;
const SECOND_TRANSACTION = 2;

const db = createDb(TEST_DATABASE_URL);

async function openAndMarkPosition(input: {
  readonly email: string;
  readonly symbol: string;
  readonly side: "buy" | "sell";
  readonly quantity: number;
  readonly openPrice: number;
  readonly lastSettlePrice: number;
  readonly key: string;
}): Promise<{ readonly userId: string; readonly accountId: string; readonly cashBeforeExpiry: number }> {
  const userId = await createVerifiedTestUser(db, input.email);
  const { derivatives } = await ensurePersonalAccounts(db, { userId, now: MTM_NOW });
  const contract = (await loadFuturesContract(db, input.symbol))!;
  const rules = (await loadRuleSet(db, LAST_TRADING_DATE)).futures;

  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, derivatives.id);
    const pos = await lockFuturesPosition(trx, { accountId: derivatives.id, symbol: input.symbol });
    const outcome = derivativesPolicy.fillPostings({
      accountId: derivatives.id,
      symbol: input.symbol,
      side: input.side,
      fill: { quantity: input.quantity, price: input.openPrice },
      position: pos,
      contract,
      rules,
    });
    await postJournal(trx, {
      accountId: derivatives.id,
      kind: "order_fill",
      refType: "account",
      refId: derivatives.id,
      tradingDate: LAST_TRADING_DATE,
      occurredAt: MTM_NOW,
      idempotencyKey: input.key,
      postings: outcome.postings,
    });
    await saveFuturesPositionPrices(trx, {
      accountId: derivatives.id,
      symbol: input.symbol,
      position: outcome.next,
    });
  });

  await seedOhlcvBar(input.symbol, LAST_TRADING_DATE, input.lastSettlePrice);
  await markFuturesToMarket(db, { tradingDate: LAST_TRADING_DATE, now: MTM_NOW });

  const balance = await db
    .selectFrom("futures_balances")
    .select("cash")
    .where("account_id", "=", derivatives.id)
    .executeTakeFirstOrThrow();

  return { userId, accountId: derivatives.id, cashBeforeExpiry: balance.cash };
}

async function seedOhlcvBar(symbol: string, date: string, close: number): Promise<void> {
  await db
    .insertInto("ohlcv_1d")
    .values({
      symbol,
      date,
      open: close,
      high: close,
      low: close,
      close,
      volume: 100,
      source: "ohlcv_1m",
    })
    .onConflict((oc) => oc.columns(["symbol", "date"]).doUpdateSet({ close }))
    .execute();
}

async function countSettlementJournals(accountId: string): Promise<number> {
  const rows = await db
    .selectFrom("ledger_journals")
    .select("id")
    .where("account_id", "=", accountId)
    .where("kind", "=", "futures_settlement")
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

async function resetTestFixtures(): Promise<void> {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await db
    .deleteFrom("ohlcv_1d")
    .where("symbol", "=", UNDERLYING_INDEX)
    .where("date", "in", [LAST_TRADING_DATE, RUN_DATE])
    .execute();
  await createTestFutureContract(db, { symbol: CONTRACT_A, lastTradingDate: LAST_TRADING_DATE });
}

beforeAll(async () => {
  await resetTestFixtures();
});

beforeEach(async () => {
  await resetTestFixtures();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await db
    .deleteFrom("ohlcv_1d")
    .where("symbol", "=", UNDERLYING_INDEX)
    .where("date", "in", [LAST_TRADING_DATE, RUN_DATE])
    .execute();
  await closeDb(db);
});

async function assertSettledLongState(input: {
  readonly userId: string;
  readonly accountId: string;
  readonly cashBeforeExpiry: number;
}): Promise<void> {
  const state = await readFuturesAccountState(db, { accountId: input.accountId, marks: new Map() });
  expect(state.cash).toBe(input.cashBeforeExpiry + EXPECTED_SETTLE_PNL);
  expect(state.positions).toEqual([]);

  const posRow = await db
    .selectFrom("futures_positions")
    .select(["net_qty", "avg_price", "last_settle_price"])
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", CONTRACT_A)
    .executeTakeFirstOrThrow();
  expect(posRow).toEqual({ net_qty: 0, avg_price: 0, last_settle_price: null });

  const instrument = await db
    .selectFrom("instruments")
    .select("status")
    .where("symbol", "=", CONTRACT_A)
    .executeTakeFirstOrThrow();
  expect(instrument.status).toBe("expired");

  const settlement = await db
    .selectFrom("instrument_settlements")
    .select(["settled_on", "settlement_price", "closes_source"])
    .where("symbol", "=", CONTRACT_A)
    .executeTakeFirstOrThrow();
  expect(settlement).toEqual({
    settled_on: RUN_DATE,
    settlement_price: VN30_CLOSE_LAST_DAY,
    closes_source: "ohlcv_1d",
  });

  const notifications = await listNotifications(db, { userId: input.userId, limit: 10 });
  expect(notifications.items).toHaveLength(1);
  expect(notifications.items[0]).toMatchObject({
    type: "futures_settled",
    payload: {
      accountId: input.accountId,
      symbol: CONTRACT_A,
      finalPrice: VN30_CLOSE_LAST_DAY,
      pnl: EXPECTED_SETTLE_PNL,
    },
  });
}

describe("settleExpiredFutures", () => {
  it("settles a long against the VN30 close of the last trading day", async () => {
    const { userId, accountId, cashBeforeExpiry } = await openAndMarkPosition({
      email: `futx-long@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      openPrice: OPEN_PRICE,
      lastSettlePrice: LAST_SETTLE_PRICE,
      key: `futx-open-long:${LAST_TRADING_DATE}`,
    });
    await seedOhlcvBar(UNDERLYING_INDEX, LAST_TRADING_DATE, VN30_CLOSE_LAST_DAY);

    const run = await settleExpiredFutures(db, { tradingDate: RUN_DATE, now: RUN_NOW });
    expect(run).toMatchObject({ contracts: [CONTRACT_A], accounts: 1, missingPrices: [] });
    expect(run.notifications).toHaveLength(1);
    expect(run.notifications[0]).toMatchObject({ userId, type: "futures_settled" });

    await assertSettledLongState({ userId, accountId, cashBeforeExpiry });
    expect(await countSettlementJournals(accountId)).toBe(1);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("uses the last trading day close, not the run day close", async () => {
    const { accountId, cashBeforeExpiry } = await openAndMarkPosition({
      email: `futx-anchor@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      openPrice: OPEN_PRICE,
      lastSettlePrice: LAST_SETTLE_PRICE,
      key: `futx-open-anchor:${LAST_TRADING_DATE}`,
    });
    await seedOhlcvBar(UNDERLYING_INDEX, LAST_TRADING_DATE, VN30_CLOSE_LAST_DAY);
    await seedOhlcvBar(UNDERLYING_INDEX, RUN_DATE, VN30_CLOSE_RUN_DAY);

    const run = await settleExpiredFutures(db, { tradingDate: RUN_DATE, now: RUN_NOW });
    expect(run.contracts).toEqual([CONTRACT_A]);

    const state = await readFuturesAccountState(db, { accountId, marks: new Map() });
    expect(state.cash).toBe(cashBeforeExpiry + EXPECTED_SETTLE_PNL);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("settleExpiredFutures pre-expired instruments", () => {
  it("settles open positions even when instruments.status is already expired", async () => {
    const { userId, accountId, cashBeforeExpiry } = await openAndMarkPosition({
      email: `futx-pre-expired@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      openPrice: OPEN_PRICE,
      lastSettlePrice: LAST_SETTLE_PRICE,
      key: `futx-open-pre-expired:${LAST_TRADING_DATE}`,
    });
    await seedOhlcvBar(UNDERLYING_INDEX, LAST_TRADING_DATE, VN30_CLOSE_LAST_DAY);
    await db
      .updateTable("instruments")
      .set({ status: "expired" })
      .where("symbol", "=", CONTRACT_A)
      .execute();

    const run = await settleExpiredFutures(db, { tradingDate: RUN_DATE, now: RUN_NOW });
    expect(run).toMatchObject({ contracts: [CONTRACT_A], accounts: 1, missingPrices: [] });
    expect(run.notifications).toHaveLength(1);
    expect(run.notifications[0]).toMatchObject({ userId, type: "futures_settled" });

    await assertSettledLongState({ userId, accountId, cashBeforeExpiry });
    expect(await countSettlementJournals(accountId)).toBe(1);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("settleExpiredFutures idempotency", () => {
  it("rerun is idempotent", async () => {
    const { userId, accountId, cashBeforeExpiry } = await openAndMarkPosition({
      email: `futx-rerun@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      openPrice: OPEN_PRICE,
      lastSettlePrice: LAST_SETTLE_PRICE,
      key: `futx-open-rerun:${LAST_TRADING_DATE}`,
    });
    await seedOhlcvBar(UNDERLYING_INDEX, LAST_TRADING_DATE, VN30_CLOSE_LAST_DAY);

    const first = await settleExpiredFutures(db, { tradingDate: RUN_DATE, now: RUN_NOW });
    expect(first).toMatchObject({ contracts: [CONTRACT_A], accounts: 1, missingPrices: [] });

    const second = await settleExpiredFutures(db, { tradingDate: RUN_DATE, now: RUN_NOW });
    expect(second).toEqual({ contracts: [], accounts: 0, missingPrices: [], notifications: [] });

    const state = await readFuturesAccountState(db, { accountId, marks: new Map() });
    expect(state.cash).toBe(cashBeforeExpiry + EXPECTED_SETTLE_PNL);
    expect(await countSettlementJournals(accountId)).toBe(1);
    const notifications = await listNotifications(db, { userId, limit: 10 });
    expect(notifications.items).toHaveLength(1);
  });
});

describe("settleExpiredFutures crash recovery", () => {
  it("crash mid-accounts then rerun settles each once", async () => {
    const first = await openAndMarkPosition({
      email: `futx-crash1@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      openPrice: OPEN_PRICE,
      lastSettlePrice: LAST_SETTLE_PRICE,
      key: `futx-crash-1:${LAST_TRADING_DATE}`,
    });
    const second = await openAndMarkPosition({
      email: `futx-crash2@${DOMAIN}`,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      openPrice: OPEN_PRICE,
      lastSettlePrice: LAST_SETTLE_PRICE,
      key: `futx-crash-2:${LAST_TRADING_DATE}`,
    });
    await seedOhlcvBar(UNDERLYING_INDEX, LAST_TRADING_DATE, VN30_CLOSE_LAST_DAY);

    const crashingDatabase = failOnTransactionCall(db, SECOND_TRANSACTION);
    await expect(
      settleExpiredFutures(crashingDatabase, { tradingDate: RUN_DATE, now: RUN_NOW }),
    ).rejects.toThrow(/simulated crash/);

    const totalBeforeRerun =
      (await countSettlementJournals(first.accountId)) +
      (await countSettlementJournals(second.accountId));
    expect(totalBeforeRerun).toBe(1);

    const beforeStatus = await db
      .selectFrom("instruments")
      .select("status")
      .where("symbol", "=", CONTRACT_A)
      .executeTakeFirstOrThrow();
    expect(beforeStatus.status).toBe("listed");

    const rerun = await settleExpiredFutures(db, { tradingDate: RUN_DATE, now: RUN_NOW });
    expect(rerun).toMatchObject({ contracts: [CONTRACT_A], accounts: 1, missingPrices: [] });

    expect(await countSettlementJournals(first.accountId)).toBe(1);
    expect(await countSettlementJournals(second.accountId)).toBe(1);
    expect(await reconcileAccount(db, first.accountId)).toEqual([]);
    expect(await reconcileAccount(db, second.accountId)).toEqual([]);

    const afterStatus = await db
      .selectFrom("instruments")
      .select("status")
      .where("symbol", "=", CONTRACT_A)
      .executeTakeFirstOrThrow();
    expect(afterStatus.status).toBe("expired");
  });
});

describe("settleExpiredFutures missing prices", () => {
  it("missing VN30 close leaves the contract open and reports it", async () => {
    await createTestFutureContract(db, { symbol: CONTRACT_B, lastTradingDate: LAST_TRADING_DATE });
    const { accountId, cashBeforeExpiry } = await openAndMarkPosition({
      email: `futx-missing@${DOMAIN}`,
      symbol: CONTRACT_B,
      side: "buy",
      quantity: 1,
      openPrice: OPEN_PRICE,
      lastSettlePrice: LAST_SETTLE_PRICE,
      key: `futx-open-missing:${LAST_TRADING_DATE}`,
    });

    const run = await settleExpiredFutures(db, { tradingDate: RUN_DATE, now: RUN_NOW });
    expect(run.contracts).toEqual([]);
    expect(run.accounts).toBe(0);
    expect(run.missingPrices).toContain(CONTRACT_B);

    const instrument = await db
      .selectFrom("instruments")
      .select("status")
      .where("symbol", "=", CONTRACT_B)
      .executeTakeFirstOrThrow();
    expect(instrument.status).toBe("listed");

    const state = await readFuturesAccountState(db, { accountId, marks: new Map() });
    expect(state.cash).toBe(cashBeforeExpiry);
    expect(state.positions).toHaveLength(1);
    expect(state.positions[0]?.netQuantity).toBe(1);
  });
});
