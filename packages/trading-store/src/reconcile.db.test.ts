import { closeDb, createDb } from "@gemtrade/db";
import { basePolicy, CASH_UNIT, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ensureBaseAccount, insertOrder, lockAccount, postJournal, reconcileAccount } from "./index.js";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const DOMAIN = "ts-reconcile.example";
const NOW = new Date("2026-11-23T03:00:00.000Z");
const TRADE_DATE = "2026-11-23";
const PREFIX = "TSR_";
const SYMBOL = `${PREFIX}FPT`;
const ORPHAN_HOLD_CASH = 4_456_675;
const ORPHAN_HOLD_SHARES = 100;
const SNAPSHOT_SHARES = 100;
const SNAPSHOT_LIMIT_PRICE = 45_000;
const POLL_INTERVAL_MS = 20;
const POLL_TIMEOUT_MS = 10_000;
const db = createDb(TEST_DATABASE_URL);

async function waitUntil(check: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out after ${String(POLL_TIMEOUT_MS)} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

async function isBlockedOnOrders(): Promise<boolean> {
  const { rows } = await sql<{ waiting: number }>`
    SELECT count(*)::int AS waiting FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%from "orders"%'`.execute(db);
  return (rows[0]?.waiting ?? 0) > 0;
}

async function seedShares(accountId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    await postJournal(trx, {
      accountId, kind: "account_open", refType: "account", refId: accountId,
      tradingDate: TRADE_DATE, occurredAt: NOW, idempotencyKey: `snapshot-shares:${accountId}`,
      postings: [
        { accountId, bucket: "sec.available", unit: SYMBOL, amount: SNAPSHOT_SHARES, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYMBOL, amount: -SNAPSHOT_SHARES, availableOn: null },
      ],
    });
  });
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("reconcileAccount open-order holds (review m3)", () => {
  it("reports held cash and held shares that no open order accounts for", async () => {
    const userId = await createVerifiedTestUser(db, `r1@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: NOW })).id;
    await db.transaction().execute(async (trx) => {
      await lockAccount(trx, accountId);
      await postJournal(trx, {
        accountId, kind: "account_open", refType: "account", refId: accountId,
        tradingDate: TRADE_DATE, occurredAt: NOW, idempotencyKey: `seed-shares:${accountId}`,
        postings: [
          { accountId, bucket: "sec.available", unit: SYMBOL, amount: ORPHAN_HOLD_SHARES, availableOn: null },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYMBOL, amount: -ORPHAN_HOLD_SHARES, availableOn: null },
        ],
      });
      for (const side of ["buy", "sell"] as const) {
        await postJournal(trx, {
          accountId, kind: "order_hold", refType: "account", refId: accountId,
          tradingDate: TRADE_DATE, occurredAt: NOW, idempotencyKey: `orphan-${side}:${accountId}`,
          postings: basePolicy.holdPostings({
            accountId, symbol: SYMBOL, side, quantity: ORPHAN_HOLD_SHARES, holdCash: ORPHAN_HOLD_CASH,
          }),
        });
      }
    });

    expect(await reconcileAccount(db, accountId)).toEqual(
      expect.arrayContaining([
        { bucket: "orders.held_cash", unit: CASH_UNIT, ledger: ORPHAN_HOLD_CASH, projection: 0 },
        { bucket: "orders.held_qty", unit: SYMBOL, ledger: ORPHAN_HOLD_SHARES, projection: 0 },
      ]),
    );
  });
});

describe("reconcileAccount snapshot (review I4)", () => {
  it("a sell placed while reconcile is reading is not reported as a mismatch", async () => {
    const userId = await createVerifiedTestUser(db, `r2@${DOMAIN}`);
    const accountId = (await ensureBaseAccount(db, { userId, now: NOW })).id;
    await seedShares(accountId);

    let releaseWriter: () => void = () => undefined;
    const writerGate = new Promise<void>((resolve) => { releaseWriter = resolve; });
    let signalLocked: () => void = () => undefined;
    const ordersLocked = new Promise<void>((resolve) => { signalLocked = resolve; });
    const writer = db.transaction().execute(async (trx) => {
      await sql`LOCK TABLE orders IN ACCESS EXCLUSIVE MODE`.execute(trx);
      signalLocked();
      await writerGate;
      await lockAccount(trx, accountId);
      await postJournal(trx, {
        accountId, kind: "order_hold", refType: "account", refId: accountId,
        tradingDate: TRADE_DATE, occurredAt: NOW, idempotencyKey: `snapshot-hold:${accountId}`,
        postings: basePolicy.holdPostings({ accountId, symbol: SYMBOL, side: "sell", quantity: SNAPSHOT_SHARES, holdCash: 0 }),
      });
      await insertOrder(trx, {
        account_id: accountId, client_order_id: "snapshot-sell", symbol: SYMBOL, market: "HOSE", side: "sell", type: "LO",
        qty: SNAPSHOT_SHARES, limit_price: SNAPSHOT_LIMIT_PRICE, hold_price: null, held_cash_remaining: 0,
        request_fingerprint: "snapshot", placed_at: NOW, eligible_from: NOW, trading_date: TRADE_DATE,
      });
    });
    await ordersLocked;

    const reconciling = reconcileAccount(db, accountId);
    await waitUntil(isBlockedOnOrders, "reconcile to block on the orders table");
    releaseWriter();
    await writer;

    expect(await reconciling).toEqual([]);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});
