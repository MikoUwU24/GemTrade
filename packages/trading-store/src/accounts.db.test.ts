import { BASE_INITIAL_CASH, DERIVATIVES_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  AccountLockTimeout,
  ensureBaseAccount,
  ensurePersonalAccounts,
  lockAccount,
  reconcileAccount,
} from "./index.js";
import { createVerifiedTestUser, deleteTestUsers, TEST_DATABASE_URL } from "./test-support.js";

const DOMAIN = "ts-accounts.example";
const db = createDb(TEST_DATABASE_URL);
const NOW = new Date("2026-11-23T03:00:00.000Z");
let userId = "";

async function cash(accountId: string): Promise<{ available: number; held: number }> {
  return db
    .selectFrom("cash_balances")
    .select(["available", "held"])
    .where("account_id", "=", accountId)
    .executeTakeFirstOrThrow();
}

async function futuresCash(accountId: string): Promise<number> {
  const row = await db
    .selectFrom("futures_balances")
    .select("cash")
    .where("account_id", "=", accountId)
    .executeTakeFirstOrThrow();
  return row.cash;
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  userId = await createVerifiedTestUser(db, `u1@${DOMAIN}`);
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await closeDb(db);
});

describe("accounts", () => {
  it("ensureBaseAccount creates one account with 1,000,000,000 VND even when called concurrently", async () => {
    const concurrentCalls = 5;
    const accounts = await Promise.all(
      Array.from({ length: concurrentCalls }, () => ensureBaseAccount(db, { userId, now: NOW })),
    );
    expect(new Set(accounts.map((account) => account.id)).size).toBe(1);
    const accountId = accounts[0]!.id;
    expect(await cash(accountId)).toEqual({ available: BASE_INITIAL_CASH, held: 0 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("lockAccount raises AccountLockTimeout when another transaction holds the row", async () => {
    const account = await ensureBaseAccount(db, { userId, now: NOW });
    let releaseLock!: () => void;
    const locked = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    let signalLocked!: () => void;
    const txAHolding = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });

    const holder = db.transaction().execute(async (trx) => {
      await lockAccount(trx, account.id);
      signalLocked();
      await locked;
    });

    await txAHolding;
    await expect(
      db.transaction().execute((trx) => lockAccount(trx, account.id, { lockTimeoutMs: 100 })),
    ).rejects.toBeInstanceOf(AccountLockTimeout);

    releaseLock();
    await holder;
  });

  it("ensurePersonalAccounts creates base 1B and derivatives 500M once under concurrency (BR-30)", async () => {
    const user2 = await createVerifiedTestUser(db, `u2@${DOMAIN}`);
    const concurrentCalls = 5;
    const runs = await Promise.all(
      Array.from({ length: concurrentCalls }, () => ensurePersonalAccounts(db, { userId: user2, now: NOW })),
    );
    expect(new Set(runs.map((run) => run.derivatives.id)).size).toBe(1);
    const first = runs[0]!;
    expect(await futuresCash(first.derivatives.id)).toBe(DERIVATIVES_INITIAL_CASH);
    expect(await cash(first.base.id)).toEqual({ available: BASE_INITIAL_CASH, held: 0 });
    for (const id of [first.base.id, first.derivatives.id]) {
      expect(await reconcileAccount(db, id)).toEqual([]);
    }
  });
});
