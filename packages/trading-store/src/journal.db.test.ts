import { BASE_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import { CASH_UNIT, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import type { Transaction } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ensureBaseAccount, postJournal, UnbalancedJournalError } from "./index.js";
import { createVerifiedTestUser, deleteTestUsers, TEST_DATABASE_URL } from "./test-support.js";

const DOMAIN = "ts-journal.example";
const db = createDb(TEST_DATABASE_URL);
const NOW = new Date("2026-11-23T03:00:00.000Z");
const OVERDRAW_EXTRA = 1000;
let accountId = "";

function inTx<T>(operation: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
  return db.transaction().execute(operation);
}

async function cash(): Promise<{ available: number; held: number }> {
  return db
    .selectFrom("cash_balances")
    .select(["available", "held"])
    .where("account_id", "=", accountId)
    .executeTakeFirstOrThrow();
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  const userId = await createVerifiedTestUser(db, `u1@${DOMAIN}`);
  const account = await ensureBaseAccount(db, { userId, now: NOW });
  accountId = account.id;
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await closeDb(db);
});

describe("postJournal", () => {
  it("postJournal is idempotent by key and leaves projections unchanged on replay", async () => {
    const holdAmount = 4_456_675;
    const hold = {
      accountId,
      kind: "order_hold" as const,
      refType: "order" as const,
      refId: "00000000-0000-0000-0000-000000000001",
      tradingDate: "2026-11-23",
      occurredAt: NOW,
      idempotencyKey: "hold:test-1",
      postings: [
        { accountId, bucket: "cash.available" as const, unit: CASH_UNIT, amount: -holdAmount, availableOn: null },
        { accountId, bucket: "cash.held" as const, unit: CASH_UNIT, amount: holdAmount, availableOn: null },
      ],
    };

    expect(await inTx((trx) => postJournal(trx, hold))).toBe(true);
    expect(await inTx((trx) => postJournal(trx, hold))).toBe(false);
    expect(await cash()).toEqual({ available: BASE_INITIAL_CASH - holdAmount, held: holdAmount });
  });

  it("refuses an unbalanced draft before touching the DB", async () => {
    const unbalanced = {
      accountId,
      kind: "order_hold" as const,
      refType: "order" as const,
      refId: "00000000-0000-0000-0000-000000000002",
      tradingDate: "2026-11-23",
      occurredAt: NOW,
      idempotencyKey: "hold:unbalanced",
      postings: [
        { accountId, bucket: "cash.available" as const, unit: CASH_UNIT, amount: -100, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market" as const, unit: CASH_UNIT, amount: 99, availableOn: null },
      ],
    };
    await expect(inTx((trx) => postJournal(trx, unbalanced))).rejects.toBeInstanceOf(UnbalancedJournalError);
  });
});

describe("postJournal constraints", () => {
  it("a hold larger than cash.available fails the cash_balances CHECK and rolls back", async () => {
    const tooLarge = BASE_INITIAL_CASH + OVERDRAW_EXTRA;
    const overdraw = {
      accountId,
      kind: "order_hold" as const,
      refType: "order" as const,
      refId: "00000000-0000-0000-0000-000000000003",
      tradingDate: "2026-11-23",
      occurredAt: NOW,
      idempotencyKey: "hold:overdraw",
      postings: [
        { accountId, bucket: "cash.available" as const, unit: CASH_UNIT, amount: -tooLarge, availableOn: null },
        { accountId, bucket: "cash.held" as const, unit: CASH_UNIT, amount: tooLarge, availableOn: null },
      ],
    };
    await expect(inTx((trx) => postJournal(trx, overdraw))).rejects.toThrow(/check constraint/);
  });
});
