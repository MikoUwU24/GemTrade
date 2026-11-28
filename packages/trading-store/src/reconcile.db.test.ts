import { closeDb, createDb } from "@gemtrade/db";
import { basePolicy, CASH_UNIT, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ensureBaseAccount, lockAccount, postJournal, reconcileAccount } from "./index.js";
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
const db = createDb(TEST_DATABASE_URL);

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
