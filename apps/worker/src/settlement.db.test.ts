import { randomUUID } from "node:crypto";

import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  loadRuleSet,
  postJournal,
  reconcileAccount,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { runMatcher } from "./matcher/matcher.js";
import { placeTestOrder, silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL, waitForSubscriber, waitUntil } from "./matcher/test-support.js";
import { SettlementTrigger } from "./settlement.js";

const DOMAIN = "wk-settle.example";
const PREFIX = "WKS_";
const SYMBOL = `${PREFIX}FPT`;
const SETTLE_DATE = "2026-11-25";
const BUY_DATE = "2026-11-23";
const WAIT_SHORT_MS = 50;
const EXPECTED_QTY = 100;
const REPLAY_OPEN = 45_900;
const REPLAY_HIGH = 46_100;
const REPLAY_LOW = 45_850;
const REPLAY_CLOSE = 46_000;
const REPLAY_VOL = 5_000;
const REPLAY_BAR = [REPLAY_OPEN, REPLAY_HIGH, REPLAY_LOW, REPLAY_CLOSE, REPLAY_VOL] as const;
const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values({ symbol: SYMBOL, trading_date: SETTLE_DATE, ref: 44_900, ceil: 48_000, floor: 41_800, source: "test" })
    .execute();
});

beforeEach(async () => {
  await deleteTestUsers(db, DOMAIN);
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

describe("worker settlement trigger", () => {
  it("settles due lots at start-up (live clock)", async () => {
    const userId = await createVerifiedTestUser(db, `s1@${DOMAIN}`);
    const now = new Date("2026-11-25T02:00:00.000Z"); // 09:00 VN
    const accountId = (await ensureBaseAccount(db, { userId, now })).id;
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId, kind: "order_fill", refType: "order", refId: "00000000-0000-0000-0000-000000000020",
        tradingDate: BUY_DATE, occurredAt: now, idempotencyKey: `s1-seed:${accountId}`,
        postings: [
          { accountId, bucket: "sec.pending", unit: SYMBOL, amount: 100, availableOn: SETTLE_DATE },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYMBOL, amount: -100, availableOn: null },
        ],
      }),
    );

    const trigger = new SettlementTrigger({ db, log: silentLog });
    await trigger.onMarketTime(now);
    const pos = await db.selectFrom("positions").select(["qty_available", "qty_pending"]).where("account_id", "=", accountId).executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_available: 100, qty_pending: 0 });
  });

  it("runs again only when the trading date changes", async () => {
    const expectedSecondCall = 2;
    const spyRun = vi.fn(async () => ({ accountsChecked: 0, journalsPosted: 0 }));
    const trigger = new SettlementTrigger({ db, log: silentLog, run: spyRun });
    await trigger.onMarketTime(new Date("2026-11-25T02:00:00.000Z"));
    await trigger.onMarketTime(new Date("2026-11-25T07:00:00.000Z"));
    expect(spyRun).toHaveBeenCalledTimes(1);
    await trigger.onMarketTime(new Date("2026-11-26T02:00:00.000Z"));
    expect(spyRun).toHaveBeenCalledTimes(expectedSecondCall);
  });
});

async function waitForSettledQty(accountId: string, quantity: number): Promise<void> {
  await waitUntil(async () => {
    const position = await db.selectFrom("positions").select("qty_available").where("account_id", "=", accountId).executeTakeFirst();
    return position?.qty_available === quantity;
  }, "T+2 settlement on the replay date change");
}

async function waitForFill(orderId: string): Promise<void> {
  await waitUntil(async () => {
    const rows = await db.selectFrom("fills").select("id").where("order_id", "=", orderId).execute();
    return rows.length > 0;
  }, `a fill for order ${orderId}`);
}

describe("worker replay settlement", () => {
  it("replay clock date change triggers settlement and sell of settled shares fills", async () => {
    const userId = await createVerifiedTestUser(db, `s3@${DOMAIN}`);
    const buyTime = new Date("2026-11-23T03:00:00.000Z");
    const accountId = (await ensureBaseAccount(db, { userId, now: buyTime })).id;
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId, kind: "order_fill", refType: "order", refId: "00000000-0000-0000-0000-000000000021",
        tradingDate: BUY_DATE, occurredAt: buyTime, idempotencyKey: `s3-seed:${accountId}`,
        postings: [
          { accountId, bucket: "sec.pending", unit: SYMBOL, amount: EXPECTED_QTY, availableOn: SETTLE_DATE },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYMBOL, amount: -EXPECTED_QTY, availableOn: null },
        ],
      }),
    );
    const sysSessionChannel = `test:sys:${randomUUID()}`;
    const stream = `test:bars:${randomUUID()}`;
    const controller = new AbortController();
    const run = runMatcher({
      db, redis, subscriber: sub, rules: (d) => loadRuleSet(db, d),
      now: () => buyTime, marketClockMode: "replay", log: silentLog,
      stream, group: `g-${randomUUID()}`, consumer: "c1", blockMs: 50, graceMs: 0,
      channels: { tradeOrders: `test:to:${randomUUID()}`, sysSession: sysSessionChannel },
    }, controller.signal);

    await waitForSubscriber(redis, sysSessionChannel);
    await redis.publish(sysSessionChannel, JSON.stringify({ v: 1, kind: "clock", ts: Date.parse("2026-11-24T09:00:00+07:00") }));
    await new Promise((r) => setTimeout(r, WAIT_SHORT_MS));
    const d1Pos = await db.selectFrom("positions").select("qty_available").where("account_id", "=", accountId).executeTakeFirstOrThrow();
    expect(d1Pos.qty_available).toBe(0);

    await redis.publish(sysSessionChannel, JSON.stringify({ v: 1, kind: "clock", ts: Date.parse("2026-11-25T09:00:00+07:00") }));
    await waitForSettledQty(accountId, EXPECTED_QTY);
    const settledPos = await db.selectFrom("positions").select("qty_available").where("account_id", "=", accountId).executeTakeFirstOrThrow();
    expect(settledPos.qty_available).toBe(EXPECTED_QTY);

    const rules = await loadRuleSet(db, SETTLE_DATE);
    const sellId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "sell", type: "LO", quantity: EXPECTED_QTY, limitPrice: REPLAY_CLOSE,
      placedAt: new Date("2026-11-25T03:04:00.000Z"), tradingDate: SETTLE_DATE, rules,
    });
    const barTs = Date.parse("2026-11-25T10:05:00+07:00");
    await redis.xadd(stream, "*", "v", "1", "sym", SYMBOL, "b", JSON.stringify([barTs, ...REPLAY_BAR]), "closed", "true");
    await waitForFill(sellId);
    controller.abort();
    await run;

    const fillRows = await db.selectFrom("fills").select(["bar_ts", "qty", "price", "fee", "tax"]).where("order_id", "=", sellId).execute();
    const mapped = fillRows.map((r) => ({ barTs: r.bar_ts.toISOString(), quantity: r.qty, price: r.price, fee: r.fee, tax: r.tax }));
    expect(mapped).toEqual([{ barTs: new Date(barTs).toISOString(), quantity: EXPECTED_QTY, price: REPLAY_CLOSE, fee: 6_900, tax: 4_600 }]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});
