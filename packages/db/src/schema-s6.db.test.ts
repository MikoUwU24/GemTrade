import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// eslint-disable-next-line unicorn/prevent-abbreviations -- createDb/closeDb are the cross-package API names
import { closeDb, createDb } from "./client.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const db = createDb(TEST_DATABASE_URL);
const SYSTEM_ACCOUNT_ID = "00000000-0000-0000-0000-000000000000";
const TEST_SYMBOL = "S6DB1";
const TEST_FUT_SYMBOL = "S6DBFUT";
const TEST_EMAIL = "main@schema-s6.example";
const FUT_CASH_BUCKET = "fut.cash";
const FUT_POS_BUCKET = "fut.position";
const VND_UNIT = "VND";
const NEGATIVE_FUT_CASH = -5_000_000;
const INITIAL_DERIV_CASH = 500_000_000;

let baseAccountId = "";
let derivAccountId = "";
let keyCounter = 0;

function nextKey(prefix: string): string {
  keyCounter += 1;
  return `${prefix}-${String(keyCounter)}-${String(Date.now())}`;
}

interface PostingInput {
  readonly accountId: string;
  readonly bucket: string;
  readonly unit: string;
  readonly amount: number;
}

async function insertSimpleJournal(
  accountId: string,
  meta: { readonly kind: string; readonly refType: string; readonly refId: string },
  postings: readonly PostingInput[],
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const journal = await trx
      .insertInto("ledger_journals")
      .values({
        account_id: accountId,
        kind: meta.kind,
        ref_type: meta.refType,
        ref_id: meta.refId,
        trading_date: "2030-01-07",
        occurred_at: new Date("2030-01-07T02:00:00.000Z"),
        idempotency_key: nextKey(meta.kind),
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    await trx
      .insertInto("ledger_postings")
      .values(
        postings.map((posting) => ({
          journal_id: journal.id,
          account_id: posting.accountId,
          bucket: posting.bucket,
          unit: posting.unit,
          amount: posting.amount,
          available_on: null,
        })),
      )
      .execute();
  });
}

async function cleanupFixture(): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL gemtrade.allow_ledger_delete = 'on'`.execute(trx);
    await trx.deleteFrom("users").where("email", "like", "%@schema-s6.example").execute();
  });
  await db
    .deleteFrom("corporate_actions")
    .where("symbol", "in", [TEST_SYMBOL, TEST_FUT_SYMBOL])
    .execute();
  await db
    .deleteFrom("corporate_action_observations")
    .where("symbol", "in", [TEST_SYMBOL, TEST_FUT_SYMBOL])
    .execute();
  await db.deleteFrom("instruments").where("symbol", "in", [TEST_SYMBOL, TEST_FUT_SYMBOL]).execute();
}

beforeAll(async () => {
  await cleanupFixture();
  await db
    .insertInto("instruments")
    .values([
      { symbol: TEST_SYMBOL, exchange: "HOSE", kind: "stock", price_scale: 0 },
      { symbol: TEST_FUT_SYMBOL, exchange: "HOSE", kind: "future", price_scale: 1 },
    ])
    .execute();
  const user = await db
    .insertInto("users")
    .values({
      email: TEST_EMAIL,
      password_hash: "hash",
      nickname: "schemas6",
      terms_accepted_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const base = await db
    .insertInto("paper_accounts")
    .values({
      user_id: user.id,
      kind: "base",
      purpose: "personal",
      period_no: 1,
      initial_cash: 1_000_000_000,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  baseAccountId = base.id;

  const deriv = await db
    .insertInto("paper_accounts")
    .values({
      user_id: user.id,
      kind: "derivatives",
      purpose: "personal",
      period_no: 1,
      initial_cash: INITIAL_DERIV_CASH,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  derivAccountId = deriv.id;
});

afterAll(async () => {
  await cleanupFixture();
  await closeDb(db);
});

describe("S6 ledger & accounts schema", () => {
  it("accepts a balanced fut.cash / sys.capital journal on a derivatives account", async () => {
    await insertSimpleJournal(
      derivAccountId,
      { kind: "account_open", refType: "account", refId: derivAccountId },
      [
        {
          accountId: derivAccountId,
          bucket: FUT_CASH_BUCKET,
          unit: VND_UNIT,
          amount: INITIAL_DERIV_CASH,
        },
        {
          accountId: SYSTEM_ACCOUNT_ID,
          bucket: "sys.capital",
          unit: VND_UNIT,
          amount: -INITIAL_DERIV_CASH,
        },
      ],
    );
  });

  it("rejects fut.cash in a non-VND unit and fut.position in VND", async () => {
    await expect(
      insertSimpleJournal(
        derivAccountId,
        { kind: "order_fill", refType: "account", refId: derivAccountId },
        [
          { accountId: derivAccountId, bucket: FUT_CASH_BUCKET, unit: TEST_FUT_SYMBOL, amount: 1 },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.mtm", unit: TEST_FUT_SYMBOL, amount: -1 },
        ],
      ),
    ).rejects.toThrow(/check constraint/);

    await expect(
      insertSimpleJournal(
        derivAccountId,
        { kind: "order_fill", refType: "account", refId: derivAccountId },
        [
          { accountId: derivAccountId, bucket: FUT_POS_BUCKET, unit: VND_UNIT, amount: 1 },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.mtm", unit: VND_UNIT, amount: -1 },
        ],
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe("S6 ledger kinds & closed accounts", () => {
  it("accepts corporate_action and instrument_expiry journal kinds", async () => {
    await insertSimpleJournal(
      baseAccountId,
      { kind: "corporate_action", refType: "corporate_action", refId: "1" },
      [
        { accountId: baseAccountId, bucket: "cash.available", unit: VND_UNIT, amount: 1000 },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.corporate", unit: VND_UNIT, amount: -1000 },
      ],
    );
    await insertSimpleJournal(
      baseAccountId,
      { kind: "instrument_expiry", refType: "instrument", refId: TEST_SYMBOL },
      [
        { accountId: baseAccountId, bucket: "cash.available", unit: VND_UNIT, amount: 500 },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.corporate", unit: VND_UNIT, amount: -500 },
      ],
    );
  });

  it("a closed account must have closed_at", async () => {
    await expect(
      db
        .updateTable("paper_accounts")
        .set({ status: "closed" })
        .where("id", "=", baseAccountId)
        .execute(),
    ).rejects.toThrow(/paper_accounts_closed_at_check/);
  });
});

describe("S6 corporate_actions schema", () => {
  it("cash needs cash_per_share, stock needs a ratio, payment_date only for cash", async () => {
    await expect(
      sql`INSERT INTO corporate_actions (symbol, kind, ex_date, ratio_numerator, ratio_denominator, source, status)
          VALUES (${TEST_SYMBOL}, 'cash_dividend', '2030-02-01', 1, 10, 'dnse', 'confirmed')`.execute(
        db,
      ),
    ).rejects.toThrow(/check constraint/);

    await expect(
      sql`INSERT INTO corporate_actions (symbol, kind, ex_date, payment_date, ratio_numerator, ratio_denominator, source, status)
          VALUES (${TEST_SYMBOL}, 'stock_dividend', '2030-02-02', '2030-02-10', 1, 10, 'dnse', 'confirmed')`.execute(
        db,
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it("stock_dividend and bonus_shares share kind_class 'shares': duplicate is rejected", async () => {
    await sql`INSERT INTO corporate_actions (symbol, kind, ex_date, ratio_numerator, ratio_denominator, source, status)
              VALUES (${TEST_SYMBOL}, 'stock_dividend', '2030-02-05', 1, 10, 'dnse', 'confirmed')`.execute(
      db,
    );
    await expect(
      sql`INSERT INTO corporate_actions (symbol, kind, ex_date, ratio_numerator, ratio_denominator, source, status)
          VALUES (${TEST_SYMBOL}, 'bonus_shares', '2030-02-05', 1, 10, 'vnstock', 'confirmed')`.execute(
        db,
      ),
    ).rejects.toThrow(/duplicate key/);
  });

  it("a conflict row cannot be applied; status manual iff source manual", async () => {
    await expect(
      sql`INSERT INTO corporate_actions (symbol, kind, ex_date, cash_per_share, source, status, applied_at)
          VALUES (${TEST_SYMBOL}, 'cash_dividend', '2030-02-06', 1000, 'dnse', 'conflict', now())`.execute(
        db,
      ),
    ).rejects.toThrow(/check constraint/);

    await expect(
      sql`INSERT INTO corporate_actions (symbol, kind, ex_date, cash_per_share, source, status)
          VALUES (${TEST_SYMBOL}, 'cash_dividend', '2030-02-07', 1000, 'manual', 'confirmed')`.execute(
        db,
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe("S6 corporate_action_observations schema", () => {
  it("observations are unique per (source, symbol, kind_class, ex_date) and keep raw jsonb", async () => {
    await sql`INSERT INTO corporate_action_observations (source, symbol, kind, ex_date, cash_per_share, raw)
              VALUES ('dnse', ${TEST_SYMBOL}, 'cash_dividend', '2030-02-10', 1000, '{"raw":true}'::jsonb)`.execute(
      db,
    );
    await expect(
      sql`INSERT INTO corporate_action_observations (source, symbol, kind, ex_date, cash_per_share, raw)
          VALUES ('dnse', ${TEST_SYMBOL}, 'cash_dividend', '2030-02-10', 1500, '{"raw":2}'::jsonb)`.execute(
        db,
      ),
    ).rejects.toThrow(/duplicate key/);
  });
});

describe("S6 futures & orders schema", () => {
  it("orders: DERIVATIVES needs margin_price and no hold; HOSE buy still needs hold_price", async () => {
    await expect(
      sql`INSERT INTO orders (account_id, client_order_id, symbol, market, side, type, qty, limit_price, hold_price, held_cash_remaining, request_fingerprint, placed_at, eligible_from, trading_date)
          VALUES (${derivAccountId}, ${nextKey("o")}, ${TEST_FUT_SYMBOL}, 'DERIVATIVES', 'buy', 'LO', 1, 13000, 13000, 0, 'fp', now(), now(), '2030-01-07')`.execute(
        db,
      ),
    ).rejects.toThrow(/check constraint/);

    await expect(
      sql`INSERT INTO orders (account_id, client_order_id, symbol, market, side, type, qty, limit_price, request_fingerprint, placed_at, eligible_from, trading_date)
          VALUES (${baseAccountId}, ${nextKey("o")}, ${TEST_SYMBOL}, 'HOSE', 'buy', 'LO', 100, 45000, 'fp', now(), now(), '2030-01-07')`.execute(
        db,
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it("orders.requested_symbol accepts VN30F1M on DERIVATIVES and rejects it on HOSE or other text", async () => {
    await sql`INSERT INTO orders (account_id, client_order_id, symbol, requested_symbol, market, side, type, qty, limit_price, margin_price, request_fingerprint, placed_at, eligible_from, trading_date)
              VALUES (${derivAccountId}, ${nextKey("o")}, ${TEST_FUT_SYMBOL}, 'VN30F1M', 'DERIVATIVES', 'buy', 'LO', 1, 13000, 13000, 'fp', now(), now(), '2030-01-07')`.execute(
      db,
    );

    await expect(
      sql`INSERT INTO orders (account_id, client_order_id, symbol, requested_symbol, market, side, type, qty, limit_price, hold_price, held_cash_remaining, request_fingerprint, placed_at, eligible_from, trading_date)
          VALUES (${baseAccountId}, ${nextKey("o")}, ${TEST_SYMBOL}, 'VN30F1M', 'HOSE', 'buy', 'LO', 100, 45000, 45000, 4500000, 'fp', now(), now(), '2030-01-07')`.execute(
        db,
      ),
    ).rejects.toThrow(/orders_requested_symbol_check/);

    await expect(
      sql`INSERT INTO orders (account_id, client_order_id, symbol, requested_symbol, market, side, type, qty, limit_price, margin_price, request_fingerprint, placed_at, eligible_from, trading_date)
          VALUES (${derivAccountId}, ${nextKey("o")}, ${TEST_FUT_SYMBOL}, 'OTHER', 'DERIVATIVES', 'buy', 'LO', 1, 13000, 13000, 'fp', now(), now(), '2030-01-07')`.execute(
        db,
      ),
    ).rejects.toThrow(/orders_requested_symbol_check/);
  });
});

describe("S6 futures balances & rule seeds", () => {
  it("futures_balances.cash may be negative", async () => {
    await sql`INSERT INTO futures_balances (account_id, cash) VALUES (${derivAccountId}, ${NEGATIVE_FUT_CASH})`.execute(
      db,
    );
    const row =
      await sql<{ cash: number }>`SELECT cash FROM futures_balances WHERE account_id = ${derivAccountId}`.execute(
        db,
      );
    expect(row.rows[0]?.cash).toBe(NEGATIVE_FUT_CASH);
  });

  it("seeded VN30F and CORPORATE rows exist", async () => {
    const rows = await db
      .selectFrom("market_rule_sets")
      .select("scope")
      .where("scope", "in", ["VN30F", "CORPORATE"])
      .execute();
    expect(rows.map((row) => row.scope).sort()).toEqual(["CORPORATE", "VN30F"]);
  });

  it("ledger_postings rejects fut.* on base accounts and cash/sec on derivatives accounts (M5)", async () => {
    await expect(
      insertSimpleJournal(
        baseAccountId,
        { kind: "order_hold", refType: "account", refId: baseAccountId },
        [
          { accountId: baseAccountId, bucket: FUT_CASH_BUCKET, unit: VND_UNIT, amount: 1000 },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.mtm", unit: VND_UNIT, amount: -1000 },
        ],
      ),
    ).rejects.toThrow(/only valid on derivatives accounts/);

    await expect(
      insertSimpleJournal(
        derivAccountId,
        { kind: "order_hold", refType: "account", refId: derivAccountId },
        [
          { accountId: derivAccountId, bucket: "cash.available", unit: VND_UNIT, amount: 1000 },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.capital", unit: VND_UNIT, amount: -1000 },
        ],
      ),
    ).rejects.toThrow(/only valid on base accounts/);
  });
});
