import { BASE_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AccountLockTimeout, ensureBaseAccount, lockAccount, reconcileAccount } from "./index.js";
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
});
