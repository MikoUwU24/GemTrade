import { closeDb, createDb, type DB } from "@gemtrade/db";
import { orderRequestFingerprint } from "@gemtrade/trading-core";
import type { Insertable } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  addTradingSessions,
  cancelConditionalOrders,
  cancelOrphanedChildren,
  closeOrder,
  ensureBaseAccount,
  expireConditionalOrders,
  insertConditionalOrders,
  listActiveConditionalsForBar,
  loadPriceLimits,
  loadRuleSet,
  loadTradableInstrument,
  lockAccount,
  lockOrder,
  placeBaseOrderInTx,
} from "./index.js";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const DOMAIN = "ts-cond-store.example";
const PREFIX = "TSCS";
const SYMBOL = `${PREFIX}1`;
const TRADE_DATE = "2030-03-04";
const NOW = new Date("2030-03-04T03:00:00.000Z");
const BAR_START = new Date("2030-03-04T03:05:00.000Z");
const HOLIDAY = "2030-03-12";
const QTY = 100;
const ONE_MINUTE_MS = 60_000;

const db = createDb(TEST_DATABASE_URL);
let accountId = "";

type ConditionalInsert = Insertable<DB["conditional_orders"]>;

function row(clientRequestId: string, overrides: Partial<ConditionalInsert> = {}): ConditionalInsert {
  return {
    account_id: accountId,
    client_request_id: clientRequestId,
    symbol: SYMBOL,
    kind: "stop_loss",
    trigger_price: 44_000,
    order_type: "MKT",
    limit_price: null,
    qty: QTY,
    created_at: NOW,
    eligible_from: NOW,
    expires_on: "2030-04-30",
    ...overrides,
  };
}

async function insertRows(rows: ConditionalInsert[]) {
  return db.transaction().execute(async (trx) => insertConditionalOrders(trx, rows));
}

async function statusOf(id: string) {
  return db
    .selectFrom("conditional_orders")
    .select(["status", "cancel_reason"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
}

async function placeParentBuy(clientOrderId: string): Promise<string> {
  const instrument = (await loadTradableInstrument(db, SYMBOL))!;
  const rules = await loadRuleSet(db, TRADE_DATE);
  const limits = (await loadPriceLimits(db, { tradingDate: TRADE_DATE, instrument, rules }))!;
  const draft = { clientOrderId, side: "buy" as const, type: "LO" as const, quantity: QTY, limitPrice: 44_500 };
  return db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, accountId);
    const result = await placeBaseOrderInTx(trx, {
      account,
      draft,
      context: { instrument, phase: "CONT", limits, rules },
      fingerprint: orderRequestFingerprint({ symbol: SYMBOL, ...draft }),
      now: NOW,
      tradingDate: TRADE_DATE,
      origin: "user",
    });
    if (!result.ok) throw new Error(result.detail);
    return result.order.id;
  });
}

async function cancelParent(orderId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const order = (await lockOrder(trx, orderId))!;
    await closeOrder(trx, { order, status: "cancelled", now: NOW });
  });
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await db.deleteFrom("trading_calendar").where("date", "=", HOLIDAY).execute();
  await db.insertInto("trading_calendar").values({ date: HOLIDAY, is_trading_day: false, source: "test" }).execute();
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values({ symbol: SYMBOL, trading_date: TRADE_DATE, ref: 45_000, ceil: 48_150, floor: 41_850, source: "dnse" })
    .execute();
  const userId = await createVerifiedTestUser(db, `u@${DOMAIN}`);
  accountId = (await ensureBaseAccount(db, { userId, now: NOW })).id;
});

afterAll(async () => {
  await db.deleteFrom("trading_calendar").where("date", "=", HOLIDAY).execute();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("addTradingSessions (RF7 part 1)", () => {
  it("counts 30 sessions from Mon 2030-03-04 past weekends and the 2030-03-12 holiday to 2030-04-16", async () => {
    // 30 weekdays after 2030-03-04 is 2030-04-15; the holiday pushes it one session later.
    expect(await addTradingSessions(db, { from: TRADE_DATE, sessions: 30 })).toBe("2030-04-16");
  });

  it("returns the next session after a Friday as the following Monday", async () => {
    expect(await addTradingSessions(db, { from: "2030-03-08", sessions: 1 })).toBe("2030-03-11");
  });

  it("rejects a non-positive session count", async () => {
    await expect(addTradingSessions(db, { from: TRADE_DATE, sessions: 0 })).rejects.toThrow(/positive integer/);
  });
});

describe("listActiveConditionalsForBar", () => {
  it("returns only active rows eligible at the bar start and not past expires_on", async () => {
    const [eligible, notYet, expired, cancelled] = await insertRows([
      row("bar-eligible"),
      row("bar-not-yet", { eligible_from: new Date(BAR_START.getTime() + ONE_MINUTE_MS) }),
      row("bar-expired", { expires_on: "2030-03-03" }),
      row("bar-cancelled", { status: "cancelled", cancel_reason: "user" }),
    ]);

    const rows = await listActiveConditionalsForBar(db, { symbol: SYMBOL, barStart: BAR_START, tradingDate: TRADE_DATE });
    const ids = rows.map((candidate) => candidate.id);

    expect(ids).toContain(eligible!.id);
    expect(ids).not.toContain(notYet!.id);
    expect(ids).not.toContain(expired!.id);
    expect(ids).not.toContain(cancelled!.id);
  });
});

describe("cancelConditionalOrders", () => {
  it("cancels the active OCO rows and never touches a triggered or expired row", async () => {
    const group = "11111111-2222-4333-8444-555555555555";
    const [active, expired] = await insertRows([
      row("oco-active", { oco_group_id: group, kind: "stop_loss" }),
      row("oco-expired", { oco_group_id: group, kind: "take_profit", status: "expired" }),
    ]);

    const count = await db.transaction().execute(async (trx) =>
      cancelConditionalOrders(trx, { ocoGroupId: group, reason: "oco_sibling", now: NOW }),
    );

    expect(count).toBe(1);
    expect(await statusOf(active!.id)).toEqual({ status: "cancelled", cancel_reason: "oco_sibling" });
    expect(await statusOf(expired!.id)).toEqual({ status: "expired", cancel_reason: null });
  });

  it("refuses to run without any filter", async () => {
    await expect(
      db.transaction().execute(async (trx) => cancelConditionalOrders(trx, { reason: "user", now: NOW })),
    ).rejects.toThrow(/refusing to cancel every row/);
  });
});

describe("expireConditionalOrders", () => {
  it("expires active rows with expires_on before the trading date and is idempotent", async () => {
    const [due, lastDay] = await insertRows([
      row("exp-due", { expires_on: "2030-03-01" }),
      row("exp-last-day", { expires_on: TRADE_DATE }),
    ]);

    const first = await expireConditionalOrders(db, { tradingDate: TRADE_DATE, now: NOW });
    const second = await expireConditionalOrders(db, { tradingDate: TRADE_DATE, now: NOW });

    expect(first).toBeGreaterThanOrEqual(1);
    expect(second).toBe(0);
    expect((await statusOf(due!.id)).status).toBe("expired");
    expect((await statusOf(lastDay!.id)).status).toBe("active");
  });
});

describe("cancelOrphanedChildren", () => {
  it("cancels children of a cancelled 0-filled parent and keeps children of an open parent", async () => {
    const endedParent = await placeParentBuy("parent-ended");
    const openParent = await placeParentBuy("parent-open");
    await cancelParent(endedParent);
    const [orphan, waiting] = await insertRows([
      row("child-orphan", { parent_order_id: endedParent }),
      row("child-waiting", { parent_order_id: openParent }),
    ]);

    await cancelOrphanedChildren(db, { now: NOW });

    expect(await statusOf(orphan!.id)).toEqual({ status: "cancelled", cancel_reason: "parent_unfilled" });
    expect((await statusOf(waiting!.id)).status).toBe("active");
  });
});
