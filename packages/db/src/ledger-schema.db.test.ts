import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// eslint-disable-next-line unicorn/prevent-abbreviations -- createDb/closeDb are the cross-package API names
import { closeDb, createDb } from "./client.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const db = createDb(TEST_DATABASE_URL);
const SYSTEM_ACCOUNT_ID = "00000000-0000-0000-0000-000000000000";
const TEST_SYMBOL = "ZZLGR";
const TEST_EMAIL_MAIN = "main@ledger-schema.example";
const TEST_EMAIL_PURGE = "purge@ledger-schema.example";
const CASH_BUCKET = "cash.available";
const SYS_CAPITAL = "sys.capital";

let userId = "";
let userAccountId = "";
let journalCounter = 0;

function nextIdempotencyKey(prefix: string): string {
  journalCounter += 1;
  return `${prefix}:${String(journalCounter)}:${String(Date.now())}`;
}

async function insertJournal(
  postings: readonly {
    account_id: string;
    bucket: string;
    unit: string;
    amount: number;
    available_on?: string | null;
  }[],
): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const journal = await trx
      .insertInto("ledger_journals")
      .values({
        account_id: userAccountId,
        kind: "account_open",
        ref_type: "account",
        ref_id: userAccountId,
        trading_date: "2027-01-18",
        occurred_at: new Date("2027-01-18T02:00:00.000Z"),
        idempotency_key: nextIdempotencyKey("test"),
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    if (postings.length > 0) {
      await trx
        .insertInto("ledger_postings")
        .values(
          postings.map((posting) => ({
            journal_id: journal.id,
            account_id: posting.account_id,
            bucket: posting.bucket,
            unit: posting.unit,
            amount: posting.amount,
            available_on: posting.available_on ?? null,
          })),
        )
        .execute();
    }
    return journal.id;
  });
}

async function setupFixture(): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL gemtrade.allow_ledger_delete = 'on'`.execute(trx);
    await trx.deleteFrom("users").where("email", "like", "%@ledger-schema.example").execute();
  });
  await db.deleteFrom("instruments").where("symbol", "=", TEST_SYMBOL).execute();
  await db
    .insertInto("instruments")
    .values({ symbol: TEST_SYMBOL, exchange: "HOSE", kind: "stock", price_scale: 0 })
    .execute();

  const user = await db
    .insertInto("users")
    .values({
      email: TEST_EMAIL_MAIN,
      password_hash: "hash",
      nickname: "ledger_test",
      email_verified_at: new Date(),
      terms_accepted_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  userId = user.id;

  const account = await db
    .insertInto("paper_accounts")
    .values({ user_id: userId, kind: "base", initial_cash: 1_000_000_000 })
    .returning("id")
    .executeTakeFirstOrThrow();
  userAccountId = account.id;
}

async function teardownFixture(): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL gemtrade.allow_ledger_delete = 'on'`.execute(trx);
    await trx.deleteFrom("users").where("email", "like", "%@ledger-schema.example").execute();
  });
  await db.deleteFrom("instruments").where("symbol", "=", TEST_SYMBOL).execute();
  await closeDb(db);
}

beforeAll(setupFixture);
afterAll(teardownFixture);

describe("ledger triggers", () => {
  it("the system account exists", async () => {
    const account = await db
      .selectFrom("paper_accounts")
      .select(["kind", "user_id"])
      .where("id", "=", SYSTEM_ACCOUNT_ID)
      .executeTakeFirstOrThrow();
    expect(account).toEqual({ kind: "system", user_id: null });
  });

  it("commits a balanced journal", async () => {
    const amount = 100;
    const journalId = await insertJournal([
      { account_id: userAccountId, bucket: CASH_BUCKET, unit: "VND", amount },
      { account_id: SYSTEM_ACCOUNT_ID, bucket: SYS_CAPITAL, unit: "VND", amount: -amount },
    ]);
    expect(journalId).toBeGreaterThan(0);
  });

  it("rejects an unbalanced journal at commit", async () => {
    await expect(
      insertJournal([
        { account_id: userAccountId, bucket: CASH_BUCKET, unit: "VND", amount: 100 },
        { account_id: SYSTEM_ACCOUNT_ID, bucket: SYS_CAPITAL, unit: "VND", amount: -99 },
      ]),
    ).rejects.toThrow(/unbalanced for unit VND/);
  });

  it("rejects a journal without postings", async () => {
    await expect(insertJournal([])).rejects.toThrow(/has no postings/);
  });
});

describe("ledger constraints", () => {
  it("rejects a system bucket on a user account", async () => {
    await expect(
      insertJournal([
        { account_id: userAccountId, bucket: SYS_CAPITAL, unit: "VND", amount: -100 },
        { account_id: userAccountId, bucket: CASH_BUCKET, unit: "VND", amount: 100 },
      ]),
    ).rejects.toThrow(/check constraint/);
  });

  it("rejects UPDATE and plain DELETE of postings", async () => {
    const journalId = await insertJournal([
      { account_id: userAccountId, bucket: CASH_BUCKET, unit: "VND", amount: 50 },
      { account_id: SYSTEM_ACCOUNT_ID, bucket: SYS_CAPITAL, unit: "VND", amount: -50 },
    ]);
    await expect(
      db.updateTable("ledger_postings").set({ amount: 1 }).where("journal_id", "=", journalId).execute(),
    ).rejects.toThrow(/append-only/);
    await expect(
      db.deleteFrom("ledger_postings").where("journal_id", "=", journalId).execute(),
    ).rejects.toThrow(/append-only/);
  });
});

describe("ledger cascade", () => {
  it("allows cascade delete of a user under gemtrade.allow_ledger_delete", async () => {
    const purgeUser = await db
      .insertInto("users")
      .values({ email: TEST_EMAIL_PURGE, password_hash: "hash", nickname: "purge_test", terms_accepted_at: new Date() })
      .returning("id")
      .executeTakeFirstOrThrow();
    const purgeAccount = await db
      .insertInto("paper_accounts")
      .values({ user_id: purgeUser.id, kind: "base", initial_cash: 1_000_000_000 })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.transaction().execute(async (trx) => {
      const journal = await trx
        .insertInto("ledger_journals")
        .values({
          account_id: purgeAccount.id,
          kind: "account_open",
          ref_type: "account",
          ref_id: purgeAccount.id,
          trading_date: "2027-01-18",
          occurred_at: new Date(),
          idempotency_key: nextIdempotencyKey("purge"),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("ledger_postings")
        .values([
          { journal_id: journal.id, account_id: purgeAccount.id, bucket: CASH_BUCKET, unit: "VND", amount: 10 },
          { journal_id: journal.id, account_id: SYSTEM_ACCOUNT_ID, bucket: SYS_CAPITAL, unit: "VND", amount: -10 },
        ])
        .execute();
    });

    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL gemtrade.allow_ledger_delete = 'on'`.execute(trx);
      await trx.deleteFrom("users").where("id", "=", purgeUser.id).execute();
    });

    const remaining = await db
      .selectFrom("ledger_postings")
      .select("id")
      .where("account_id", "=", purgeAccount.id)
      .execute();
    expect(remaining).toHaveLength(0);
  });
});

describe("paper trading constraints", () => {

  it("orders: LO needs limit_price, filled needs filled_qty = qty, client_order_id unique per account", async () => {
    const baseOrder = {
      account_id: userAccountId,
      symbol: TEST_SYMBOL,
      market: "HOSE",
      side: "buy",
      qty: 100,
      hold_price: 45_000,
      held_cash_remaining: 4_506_750,
      request_fingerprint: "ZZLGR|buy|LO|100|45000",
      placed_at: new Date("2027-01-18T03:00:00.000Z"),
      eligible_from: new Date("2027-01-18T03:01:00.000Z"),
      trading_date: "2027-01-18",
    };

    await expect(
      db.insertInto("orders").values({ ...baseOrder, client_order_id: "c-no-limit", type: "LO", limit_price: null }).execute(),
    ).rejects.toThrow(/check constraint/);

    await expect(
      db
        .insertInto("orders")
        .values({ ...baseOrder, client_order_id: "c-bad-filled", type: "LO", limit_price: 45_000, status: "filled", filled_qty: 0 })
        .execute(),
    ).rejects.toThrow(/check constraint/);

    await db
      .insertInto("orders")
      .values({ ...baseOrder, client_order_id: "c-dup", type: "LO", limit_price: 45_000 })
      .execute();
    await expect(
      db.insertInto("orders").values({ ...baseOrder, client_order_id: "c-dup", type: "LO", limit_price: 45_000 }).execute(),
    ).rejects.toThrow(/duplicate key/);
  });

  it("cash_balances.available cannot go negative", async () => {
    await expect(
      db.insertInto("cash_balances").values({ account_id: userAccountId, available: -1, held: 0 }).execute(),
    ).rejects.toThrow(/check constraint/);
  });
});
