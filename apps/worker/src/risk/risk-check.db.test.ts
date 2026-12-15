import { DERIVATIVES_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { listNotifications } from "@gemtrade/notification-store";
import {
  CASH_UNIT,
  marginSnapshot,
  marginUtilizationBps,
  SYSTEM_ACCOUNT_ID,
} from "@gemtrade/trading-core";
import {
  createTestFutureContract,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  listOpenOrderIds,
  loadRuleSet,
  lockAccount,
  postJournal,
  readFuturesAccountState,
  reconcileAccount,
  saveFuturesPositionPrices,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { applyBarFill } from "../matcher/apply-bar-fill.js";

import {
  placeTestFuturesOrder,
  silentLog,
  TEST_DATABASE_URL,
  TEST_VALKEY_DB,
  TEST_VALKEY_URL,
} from "../matcher/test-support.js";
import { FuturesMarkBook } from "./futures-mark-book.js";
import { type RiskDeps, runRiskCheck } from "./risk-check.js";

const DOMAIN = "wk-risk-s7.example";
const PREFIX = "S7R";
const SYM = `${PREFIX}1`;
const TRADE_DATE = "2030-02-04";
const BAR_1000 = new Date("2030-02-04T10:00:00+07:00");
const BAR_1001 = new Date("2030-02-04T10:01:00+07:00");
const PLACED_AT = new Date("2030-02-04T09:50:00+07:00");
const ENTRY_PRICE = 13_000;
const WARN_MARK = 13_200;
const LIQ_MARK = 14_000;
const REF_PRICE = 13_100;
const CEIL_PRICE = 14_000;
const FLOOR_PRICE = 12_200;
const STANDARD_CASH = 60_000_000;
const CANCEL_TEST_CASH = 70_000_000;
const INSOLVENT_CASH = 10_000_000;
const FULL_FILL_VOLUME = 100;
const TINY_VOLUME = 5;
const EXPECTED_POST_LIQ_UTILIZATION_BPS = 5954;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);

function makeDeps(marks: FuturesMarkBook, now: () => Date = () => BAR_1000): RiskDeps {
  return {
    db,
    redis,
    rules: (tradingDate) => loadRuleSet(db, tradingDate),
    now,
    log: silentLog,
    channels: { tradeOrders: `trade:orders:risk:${PREFIX}` },
    marks,
  };
}

async function seedShortPosition(input: {
  readonly email: string;
  readonly cash: number;
  readonly netQty: number;
  readonly avgPrice: number;
}): Promise<{ readonly userId: string; readonly accountId: string }> {
  const userId = await createVerifiedTestUser(db, input.email);
  const { derivatives } = await ensurePersonalAccounts(db, { userId, now: PLACED_AT });
  const cashAdjust = input.cash - DERIVATIVES_INITIAL_CASH;
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, derivatives.id);
    await postJournal(trx, {
      accountId: derivatives.id,
      kind: "order_fill",
      refType: "account",
      refId: derivatives.id,
      tradingDate: TRADE_DATE,
      occurredAt: PLACED_AT,
      idempotencyKey: `seed-risk:${derivatives.id}`,
      postings: [
        { accountId: derivatives.id, bucket: "fut.position", unit: SYM, amount: input.netQty, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYM, amount: -input.netQty, availableOn: null },
        { accountId: derivatives.id, bucket: "fut.cash", unit: CASH_UNIT, amount: cashAdjust, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.mtm", unit: CASH_UNIT, amount: -cashAdjust, availableOn: null },
      ],
    });
    await saveFuturesPositionPrices(trx, {
      accountId: derivatives.id,
      symbol: SYM,
      position: { netQuantity: input.netQty, avgPrice: input.avgPrice, lastSettlePrice: null },
    });
  });
  return { userId, accountId: derivatives.id };
}

async function seedMarketBarAndQuote(input: {
  readonly ts: Date;
  readonly price: number;
  readonly volume: number;
}): Promise<void> {
  await db
    .insertInto("ohlcv_1m")
    .values({
      symbol: SYM,
      ts: input.ts,
      open: input.price,
      high: input.price,
      low: input.price,
      close: input.price,
      volume: input.volume,
    })
    .onConflict((oc) =>
      oc.columns(["symbol", "ts"]).doUpdateSet({
        open: input.price,
        high: input.price,
        low: input.price,
        close: input.price,
        volume: input.volume,
      }),
    )
    .execute();
  await redis.hset(
    `quote:${SYM}`,
    "json",
    JSON.stringify({
      v: 1,
      sym: SYM,
      ts: input.ts.getTime(),
      px: input.price,
      ref: REF_PRICE,
      ceil: CEIL_PRICE,
      floor: FLOOR_PRICE,
      open: input.price,
      high: input.price,
      low: input.price,
      chg: input.price - REF_PRICE,
      chgPct: 0,
      vol: input.volume,
      bid: [],
      ask: [],
      session: "CONT",
    }),
  );
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestFutureContract(db, { symbol: SYM, lastTradingDate: "2030-03-21" });
  await db
    .insertInto("reference_prices")
    .values({
      symbol: SYM,
      trading_date: TRADE_DATE,
      ref: REF_PRICE,
      ceil: CEIL_PRICE,
      floor: FLOOR_PRICE,
      source: "dnse",
    })
    .execute();
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("ohlcv_1m").where("symbol", "=", SYM).execute();
  await redis.flushdb();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("ohlcv_1m").where("symbol", "=", SYM).execute();
  await deleteTestInstruments(db, PREFIX);
  await redis.flushdb();
  await redis.quit();
  await closeDb(db);
});

describe("worker margin risk check", () => {
  it("warns once per 30 minutes", async () => {
    const { userId, accountId } = await seedShortPosition({
      email: `warn@${DOMAIN}`,
      cash: STANDARD_CASH,
      netQty: -2,
      avgPrice: ENTRY_PRICE,
    });
    const marks = new FuturesMarkBook();
    marks.update(SYM, WARN_MARK);

    const first = await runRiskCheck(makeDeps(marks, () => BAR_1000), {
      symbol: SYM,
      barTs: BAR_1000,
      phase: "CONT",
    });
    expect(first).toEqual({ checked: 1, warned: 1, liquidationOrders: 0, frozen: 0 });

    const second = await runRiskCheck(makeDeps(marks, () => BAR_1001), {
      symbol: SYM,
      barTs: BAR_1001,
      phase: "CONT",
    });
    expect(second).toEqual({ checked: 1, warned: 0, liquidationOrders: 0, frozen: 0 });

    const { items } = await listNotifications(db, { userId, limit: 10 });
    expect(items).toHaveLength(1);
    expect(items[0]?.type).toBe("margin_warning");
    expect(items[0]?.payload).toMatchObject({
      accountId,
      utilizationBps: 8014,
      netAsset: 56_000_000,
      marginInUse: 44_880_000,
    });
  });
});

describe("worker margin risk check — liquidation", () => {
  it("liquidates one contract at 1.400,0", async () => {
    const { userId, accountId } = await seedShortPosition({
      email: `liq@${DOMAIN}`,
      cash: STANDARD_CASH,
      netQty: -2,
      avgPrice: ENTRY_PRICE,
    });
    await seedMarketBarAndQuote({ ts: BAR_1000, price: LIQ_MARK, volume: FULL_FILL_VOLUME });
    const marks = new FuturesMarkBook();
    marks.update(SYM, LIQ_MARK);

    const outcome = await runRiskCheck(makeDeps(marks, () => BAR_1000), {
      symbol: SYM,
      barTs: BAR_1000,
      phase: "CONT",
    });
    expect(outcome).toEqual({ checked: 1, warned: 0, liquidationOrders: 1, frozen: 0 });

    const orders = await db
      .selectFrom("orders")
      .selectAll()
      .where("account_id", "=", accountId)
      .execute();
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      origin: "liquidation",
      side: "buy",
      type: "MKT",
      qty: 1,
      filled_qty: 1,
      status: "filled",
    });

    const { items } = await listNotifications(db, { userId, limit: 10 });
    expect(items.map((item) => item.type).sort()).toEqual(["margin_liquidation", "order_filled"]);

    const rules = await loadRuleSet(db, TRADE_DATE);
    const state = await readFuturesAccountState(db, { accountId, marks: marks.marks() });
    const snapshot = marginSnapshot({ account: state, rules: rules.futures });
    // Ex-fee/tax AT-S7-02 is 5950 bps; with 20,000 fee + 11,900 tax on 1 contract at 14,000:
    // floor(23,800,000 * 10,000 / 39,968,100) = 5954 bps (well below 8000 ok).
    expect(marginUtilizationBps(snapshot)).toBe(EXPECTED_POST_LIQ_UTILIZATION_BPS);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("worker margin risk check — idempotency & stacking", () => {
  it("does not stack liquidation orders while one is still open", async () => {
    const { userId, accountId } = await seedShortPosition({
      email: `nostack@${DOMAIN}`,
      cash: STANDARD_CASH,
      netQty: -2,
      avgPrice: ENTRY_PRICE,
    });
    await seedMarketBarAndQuote({ ts: BAR_1000, price: LIQ_MARK, volume: TINY_VOLUME });
    const marks = new FuturesMarkBook();
    marks.update(SYM, LIQ_MARK);

    const first = await runRiskCheck(makeDeps(marks, () => BAR_1000), {
      symbol: SYM,
      barTs: BAR_1000,
      phase: "CONT",
    });
    expect(first).toEqual({ checked: 1, warned: 0, liquidationOrders: 1, frozen: 0 });

    const openOrders = await db
      .selectFrom("orders")
      .select(["status", "origin", "qty", "filled_qty"])
      .where("account_id", "=", accountId)
      .execute();
    expect(openOrders).toEqual([{ status: "open", origin: "liquidation", qty: 1, filled_qty: 0 }]);

    await seedMarketBarAndQuote({ ts: BAR_1001, price: LIQ_MARK, volume: TINY_VOLUME });
    const second = await runRiskCheck(makeDeps(marks, () => BAR_1001), {
      symbol: SYM,
      barTs: BAR_1001,
      phase: "CONT",
    });
    expect(second).toEqual({ checked: 1, warned: 0, liquidationOrders: 0, frozen: 0 });

    const allOrders = await db.selectFrom("orders").select("id").where("account_id", "=", accountId).execute();
    expect(allOrders).toHaveLength(1);
    const { items } = await listNotifications(db, { userId, limit: 10 });
    expect(items).toHaveLength(1);
  });
});

describe("worker margin risk check — redelivery", () => {
  it("redelivered bar creates no second liquidation order", async () => {
    const { userId, accountId } = await seedShortPosition({
      email: `redeliver@${DOMAIN}`,
      cash: STANDARD_CASH,
      netQty: -2,
      avgPrice: ENTRY_PRICE,
    });
    await seedMarketBarAndQuote({ ts: BAR_1000, price: LIQ_MARK, volume: TINY_VOLUME });
    const marks = new FuturesMarkBook();
    marks.update(SYM, LIQ_MARK);

    const first = await runRiskCheck(makeDeps(marks, () => BAR_1000), {
      symbol: SYM,
      barTs: BAR_1000,
      phase: "CONT",
    });
    const second = await runRiskCheck(makeDeps(marks, () => BAR_1000), {
      symbol: SYM,
      barTs: BAR_1000,
      phase: "CONT",
    });

    expect(first.liquidationOrders).toBe(1);
    expect(second.liquidationOrders).toBe(0);
    const orders = await db.selectFrom("orders").select("id").where("account_id", "=", accountId).execute();
    expect(orders).toHaveLength(1);
    const { items } = await listNotifications(db, { userId, limit: 10 });
    expect(items).toHaveLength(1);
  });
});

describe("worker margin risk check — phase, cancel & insolvency", () => {
  it("outside CONT only warns", async () => {
    const { userId, accountId } = await seedShortPosition({
      email: `atc@${DOMAIN}`,
      cash: STANDARD_CASH,
      netQty: -2,
      avgPrice: ENTRY_PRICE,
    });
    await seedMarketBarAndQuote({ ts: BAR_1000, price: LIQ_MARK, volume: FULL_FILL_VOLUME });
    const marks = new FuturesMarkBook();
    marks.update(SYM, LIQ_MARK);

    const outcome = await runRiskCheck(makeDeps(marks, () => BAR_1000), {
      symbol: SYM,
      barTs: BAR_1000,
      phase: "ATC",
    });
    expect(outcome).toEqual({ checked: 1, warned: 1, liquidationOrders: 0, frozen: 0 });

    const orders = await db.selectFrom("orders").select("id").where("account_id", "=", accountId).execute();
    expect(orders).toHaveLength(0);
    const { items } = await listNotifications(db, { userId, limit: 10 });
    expect(items).toHaveLength(1);
    expect(items[0]?.type).toBe("margin_warning");
  });
});

describe("worker margin risk check — pre-cancel", () => {
  it("cancels open user orders before liquidating", async () => {
    // Cash 70M, short 2 @ 13,000, mark 13,200 -> netAsset 66M, pos margin 44.88M (6800 bps = ok).
    // Adding an open user LO sell 1 @ 13,200 adds 22.44M margin -> total margin 67.32M (10200 bps = liquidate).
    // Cancelling the user LO brings utilization back to 6800 bps (ok) -> 0 liquidation orders needed!
    const { accountId } = await seedShortPosition({
      email: `cancel@${DOMAIN}`,
      cash: CANCEL_TEST_CASH,
      netQty: -2,
      avgPrice: ENTRY_PRICE,
    });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const userOrderId = await placeTestFuturesOrder(db, {
      accountId,
      symbol: SYM,
      side: "sell",
      type: "LO",
      quantity: 1,
      limitPrice: WARN_MARK,
      placedAt: PLACED_AT,
      tradingDate: TRADE_DATE,
      rules,
    });

    const marks = new FuturesMarkBook();
    marks.update(SYM, WARN_MARK);

    const outcome = await runRiskCheck(makeDeps(marks, () => BAR_1000), {
      symbol: SYM,
      barTs: BAR_1000,
      phase: "CONT",
    });
    expect(outcome).toEqual({ checked: 1, warned: 0, liquidationOrders: 0, frozen: 0 });

    const userOrder = await db
      .selectFrom("orders")
      .select("status")
      .where("id", "=", userOrderId)
      .executeTakeFirstOrThrow();
    expect(userOrder.status).toBe("cancelled");

    const liqOrders = await db
      .selectFrom("orders")
      .select("id")
      .where("account_id", "=", accountId)
      .where("origin", "=", "liquidation")
      .execute();
    expect(liqOrders).toHaveLength(0);
  });
});

describe("worker margin risk check — pre-cancel conditional", () => {
  it("cancels open conditional futures orders before liquidating (BR-54, FR2)", async () => {
    const { accountId } = await seedShortPosition({
      email: `cancel-conditional@${DOMAIN}`,
      cash: STANDARD_CASH,
      netQty: -2,
      avgPrice: ENTRY_PRICE,
    });
    const rules = await loadRuleSet(db, TRADE_DATE);
    const conditionalOrderId = await placeTestFuturesOrder(db, {
      accountId,
      symbol: SYM,
      side: "buy",
      type: "LO",
      quantity: 1,
      limitPrice: ENTRY_PRICE,
      placedAt: PLACED_AT,
      tradingDate: TRADE_DATE,
      rules,
      origin: "conditional",
    });
    await seedMarketBarAndQuote({ ts: BAR_1000, price: LIQ_MARK, volume: FULL_FILL_VOLUME });
    const marks = new FuturesMarkBook();
    marks.update(SYM, LIQ_MARK);

    const outcome = await runRiskCheck(makeDeps(marks, () => BAR_1000), {
      symbol: SYM,
      barTs: BAR_1000,
      phase: "CONT",
    });
    expect(outcome).toEqual({ checked: 1, warned: 0, liquidationOrders: 1, frozen: 0 });

    const conditionalOrder = await db
      .selectFrom("orders")
      .select(["origin", "status"])
      .where("id", "=", conditionalOrderId)
      .executeTakeFirstOrThrow();
    expect(conditionalOrder).toEqual({ origin: "conditional", status: "cancelled" });

    const liqOrders = await db
      .selectFrom("orders")
      .select(["origin", "side", "type", "qty", "filled_qty", "status"])
      .where("account_id", "=", accountId)
      .where("origin", "=", "liquidation")
      .execute();
    expect(liqOrders).toEqual([{ origin: "liquidation", side: "buy", type: "MKT", qty: 1, filled_qty: 1, status: "filled" }]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("worker margin risk check — insolvency", () => {
  it("insolvent account is liquidated and frozen", async () => {
    const { userId, accountId } = await seedShortPosition({
      email: `insolvent@${DOMAIN}`,
      cash: INSOLVENT_CASH,
      netQty: -2,
      avgPrice: ENTRY_PRICE,
    });
    await seedMarketBarAndQuote({ ts: BAR_1000, price: LIQ_MARK, volume: FULL_FILL_VOLUME });
    const marks = new FuturesMarkBook();
    marks.update(SYM, LIQ_MARK);

    const outcome = await runRiskCheck(makeDeps(marks, () => BAR_1000), {
      symbol: SYM,
      barTs: BAR_1000,
      phase: "CONT",
    });
    expect(outcome).toEqual({ checked: 1, warned: 0, liquidationOrders: 1, frozen: 1 });

    const account = await db
      .selectFrom("paper_accounts")
      .select("status")
      .where("id", "=", accountId)
      .executeTakeFirstOrThrow();
    expect(account.status).toBe("frozen");

    const orders = await db
      .selectFrom("orders")
      .select(["origin", "side", "qty", "filled_qty", "status"])
      .where("account_id", "=", accountId)
      .execute();
    expect(orders).toEqual([{ origin: "liquidation", side: "buy", qty: 2, filled_qty: 2, status: "filled" }]);

    const { items } = await listNotifications(db, { userId, limit: 10 });
    expect(items.map((item) => item.type).sort()).toEqual(["margin_liquidation", "order_filled"]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

const NEXT_LIQ_BAR = {
  symbol: SYM,
  startMs: BAR_1001.getTime(),
  open: LIQ_MARK,
  high: LIQ_MARK,
  low: LIQ_MARK,
  close: LIQ_MARK,
  volume: FULL_FILL_VOLUME,
};

describe("worker margin risk check — frozen insolvent liquidation fill (N1)", () => {
  it("matcher still fills a pending liquidation order on a frozen insolvent account on the next bar", async () => {
    const { accountId } = await seedShortPosition({
      email: `insolvent-nextbar@${DOMAIN}`,
      cash: INSOLVENT_CASH,
      netQty: -2,
      avgPrice: ENTRY_PRICE,
    });
    // Zero-volume initial bar leaves the liquidation MKT order open after freezing the account.
    await seedMarketBarAndQuote({ ts: BAR_1000, price: LIQ_MARK, volume: 0 });
    const marks = new FuturesMarkBook();
    marks.update(SYM, LIQ_MARK);

    const outcome = await runRiskCheck(makeDeps(marks, () => BAR_1000), { symbol: SYM, barTs: BAR_1000, phase: "CONT" });
    expect(outcome).toEqual({ checked: 1, warned: 0, liquidationOrders: 1, frozen: 1 });

    const pendingOrder = await db
      .selectFrom("orders")
      .select(["id", "status", "filled_qty"])
      .where("account_id", "=", accountId)
      .executeTakeFirstOrThrow();
    expect(pendingOrder.status).toBe("open");

    const openIds = await listOpenOrderIds(db, { symbol: SYM, tradingDate: TRADE_DATE });
    expect(openIds).toContain(pendingOrder.id);

    for (const orderId of openIds) {
      await applyBarFill(makeDeps(marks, () => BAR_1001), { orderId, bar: NEXT_LIQ_BAR });
    }

    const filledOrder = await db
      .selectFrom("orders")
      .select(["status", "filled_qty"])
      .where("id", "=", pendingOrder.id)
      .executeTakeFirstOrThrow();
    expect(filledOrder).toEqual({ status: "filled", filled_qty: 2 });

    const position = await db
      .selectFrom("futures_positions")
      .select("net_qty")
      .where("account_id", "=", accountId)
      .where("symbol", "=", SYM)
      .executeTakeFirst();
    expect(position?.net_qty ?? 0).toBe(0);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});
