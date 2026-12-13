import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { closeDb as closeDatabase, createDb as createDatabase } from "./client.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const database = createDatabase(TEST_DATABASE_URL);
const SYSTEM_ACCOUNT_ID = "00000000-0000-0000-0000-000000000000";
const TEST_EMAIL = "main@international-schema.example";
const VN_SYMBOL = "ZZIVN";
const US_SYMBOL = "ZZIUS.US";
const NYSE_SYMBOL = "ZZINYS.US";
const TEST_DATE = "2030-07-15";
const TRADING_DATE = "2030-07-15";
const CHECK_VIOLATION = { code: "23514" };
const CASH_BUCKET = "cash.available";
const BASE_INITIAL_CASH = 1_000_000_000;
const INTL_INITIAL_CASH = 10_000_000;
const POSTING_AMOUNT = 10_000;
const PRICE_SCALE_VN = 0;
const PRICE_SCALE_US = 2;
const ORDER_QTY = 10;
const LIMIT_PRICE_CENTS = 20_000;
const HOLD_PRICE_CENTS = 20_000;
const HELD_CASH_CENTS = 200_000;
const BAR_OPEN = 20_000;
const BAR_HIGH = 20_100;
const BAR_LOW = 19_900;
const BAR_CLOSE = 20_050;
const BAR_VOLUME = 500;
const FX_AMOUNT_FROM = 100_000;
const SPLIT_NUMERATOR = 10;
const SPLIT_DENOMINATOR = 1;

let baseAccountId = "";
let internationalAccountId = "";
let journalCounter = 0;

function nextKey(prefix: string): string {
  journalCounter += 1;
  return `${prefix}:${String(journalCounter)}:${String(Date.now())}`;
}

interface JournalPostingInput {
  accountId: string;
  bucket: string;
  unit: string;
  amount: number;
  availableOn?: string | null;
}

async function insertJournal(
  ownerAccountId: string,
  kind: string,
  postings: readonly JournalPostingInput[],
): Promise<number> {
  return database.transaction().execute(async (transaction) => {
    const journalResult = await sql<{ id: number }>`
      INSERT INTO ledger_journals (account_id, kind, ref_type, ref_id, trading_date, occurred_at, idempotency_key)
      VALUES (${ownerAccountId}, ${kind}, 'account', ${ownerAccountId}, ${TRADING_DATE}, ${new Date("2030-07-15T14:00:00.000Z")}, ${nextKey("intl")})
      RETURNING id
    `.execute(transaction);
    const journalId = journalResult.rows[0]!.id;

    for (const posting of postings) {
      await sql`
        INSERT INTO ledger_postings (journal_id, account_id, bucket, unit, amount, available_on)
        VALUES (${journalId}, ${posting.accountId}, ${posting.bucket}, ${posting.unit}, ${posting.amount}, ${posting.availableOn ?? null})
      `.execute(transaction);
    }
    return journalId;
  });
}

async function cleanupFixture(): Promise<void> {
  await database.transaction().execute(async (transaction) => {
    await sql`SET LOCAL gemtrade.allow_ledger_delete = 'on'`.execute(transaction);
    await sql`DELETE FROM users WHERE email LIKE '%@international-schema.example'`.execute(transaction);
  });
  await sql`DELETE FROM trading_calendar WHERE source = 'intl-schema-test'`.execute(database);
  const hasFxRatesTable = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.fx_rates') IS NOT NULL AS exists
  `.execute(database);
  if (hasFxRatesTable.rows[0]?.exists) {
    await sql`DELETE FROM fx_rates WHERE source = 'intl-schema-test'`.execute(database);
  }
  await sql`DELETE FROM corporate_actions WHERE symbol IN (${VN_SYMBOL}, ${US_SYMBOL})`.execute(database);
  const hasDelayedTable = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.ohlcv_15m_delayed') IS NOT NULL AS exists
  `.execute(database);
  if (hasDelayedTable.rows[0]?.exists) {
    await sql`DELETE FROM ohlcv_15m_delayed WHERE symbol IN (${VN_SYMBOL}, ${US_SYMBOL})`.execute(database);
  }
  await sql`DELETE FROM instruments WHERE symbol IN (${VN_SYMBOL}, ${US_SYMBOL}, ${NYSE_SYMBOL})`.execute(database);
}

beforeAll(async () => {
  await cleanupFixture();

  const user = await database
    .insertInto("users")
    .values({
      email: TEST_EMAIL,
      password_hash: "hash",
      nickname: "intl_schema_test",
      email_verified_at: new Date(),
      terms_accepted_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const baseAccount = await database
    .insertInto("paper_accounts")
    .values({ user_id: user.id, kind: "base", initial_cash: BASE_INITIAL_CASH })
    .returning("id")
    .executeTakeFirstOrThrow();
  baseAccountId = baseAccount.id;

  const internationalResult = await sql<{ id: string }>`
    INSERT INTO paper_accounts (user_id, kind, initial_cash)
    VALUES (${user.id}, 'international', ${INTL_INITIAL_CASH})
    RETURNING id
  `.execute(database);
  internationalAccountId = internationalResult.rows[0]!.id;
  await database.insertInto("instruments").values([
    { symbol: US_SYMBOL, exchange: "NASDAQ", kind: "stock", price_scale: PRICE_SCALE_US, market: "us", currency: "USD" },
    { symbol: NYSE_SYMBOL, exchange: "NYSE", kind: "stock", price_scale: PRICE_SCALE_US, market: "us", currency: "USD" },
  ]).execute();
});

afterAll(async () => {
  await cleanupFixture();
  await closeDatabase(database);
});

describe("ledger currency units (RF2)", () => {
  it("rejects USD on a base account", async () => {
    await expect(
      insertJournal(baseAccountId, "account_open", [
        { accountId: baseAccountId, bucket: CASH_BUCKET, unit: "USD", amount: POSTING_AMOUNT },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.capital", unit: "USD", amount: -POSTING_AMOUNT },
      ]),
    ).rejects.toMatchObject(CHECK_VIOLATION);
  });

  it("rejects VND on an international account", async () => {
    await expect(
      insertJournal(internationalAccountId, "account_open", [
        { accountId: internationalAccountId, bucket: CASH_BUCKET, unit: "VND", amount: POSTING_AMOUNT },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.capital", unit: "VND", amount: -POSTING_AMOUNT },
      ]),
    ).rejects.toMatchObject(CHECK_VIOLATION);
  });

  it.each(["USD", "EUR", "GBP", "JPY"])("accepts %s cash on an international account", async (unit) => {
    const journalId = await insertJournal(internationalAccountId, "account_open", [
      { accountId: internationalAccountId, bucket: CASH_BUCKET, unit, amount: POSTING_AMOUNT },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.capital", unit, amount: -POSTING_AMOUNT },
    ]);
    expect(journalId).toBeGreaterThan(0);
  });

  it("allows sys.market in USD and EUR in the same balanced FX journal", async () => {
    const fxJournalId = await insertJournal(internationalAccountId, "fx_fill", [
      { accountId: internationalAccountId, bucket: "cash.held", unit: "USD", amount: -POSTING_AMOUNT },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "USD", amount: POSTING_AMOUNT },
      { accountId: internationalAccountId, bucket: CASH_BUCKET, unit: "EUR", amount: POSTING_AMOUNT },
      { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "EUR", amount: -POSTING_AMOUNT },
    ]);
    expect(fxJournalId).toBeGreaterThan(0);
  });

  it("rejects non-wallet units in cash.* on international and currency units in sec.*", async () => {
    await expect(
      insertJournal(internationalAccountId, "account_open", [
        { accountId: internationalAccountId, bucket: CASH_BUCKET, unit: "AAPL.US", amount: POSTING_AMOUNT },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.capital", unit: "AAPL.US", amount: -POSTING_AMOUNT },
      ]),
    ).rejects.toMatchObject(CHECK_VIOLATION);

    await expect(
      insertJournal(internationalAccountId, "order_fill", [
        { accountId: internationalAccountId, bucket: "sec.available", unit: "USD", amount: ORDER_QTY },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: "USD", amount: -ORDER_QTY },
      ]),
    ).rejects.toMatchObject(CHECK_VIOLATION);
  });
});

describe("trading_calendar per market", () => {
  it("accepts the same date for vn and us", async () => {
    await sql`
      INSERT INTO trading_calendar (market, date, is_trading_day, opens_at, closes_at, source)
      VALUES
        ('vn', ${TEST_DATE}, false, NULL, NULL, 'intl-schema-test'),
        ('us', ${TEST_DATE}, true, '2030-07-15T13:30:00Z', '2030-07-15T20:00:00Z', 'intl-schema-test')
    `.execute(database);

    const rows = await sql<{ market: string; is_trading_day: boolean }>`
      SELECT market, is_trading_day
      FROM trading_calendar
      WHERE date = ${TEST_DATE} AND source = 'intl-schema-test'
      ORDER BY market
    `.execute(database);
    expect(rows.rows).toEqual([
      { market: "us", is_trading_day: true },
      { market: "vn", is_trading_day: false },
    ]);
  });

  it("rejects opens_at without closes_at, closes_at without opens_at, and opens_at >= closes_at", async () => {
    await expect(
      sql`
        INSERT INTO trading_calendar (market, date, is_trading_day, opens_at, closes_at, source)
        VALUES ('us', '2030-07-16', true, '2030-07-16T13:30:00Z', NULL, 'intl-schema-test')
      `.execute(database),
    ).rejects.toMatchObject(CHECK_VIOLATION);

    await expect(
      sql`
        INSERT INTO trading_calendar (market, date, is_trading_day, opens_at, closes_at, source)
        VALUES ('us', '2030-07-17', true, NULL, '2030-07-17T20:00:00Z', 'intl-schema-test')
      `.execute(database),
    ).rejects.toMatchObject(CHECK_VIOLATION);

    await expect(
      sql`
        INSERT INTO trading_calendar (market, date, is_trading_day, opens_at, closes_at, source)
        VALUES ('us', '2030-07-18', true, '2030-07-18T20:00:00Z', '2030-07-18T13:30:00Z', 'intl-schema-test')
      `.execute(database),
    ).rejects.toMatchObject(CHECK_VIOLATION);
  });
});

describe("instruments and orders", () => {
  it("defaults existing VN instrument inserts to the VN market and VND", async () => {
    await sql`
      INSERT INTO instruments (symbol, exchange, kind, price_scale)
      VALUES (${VN_SYMBOL}, 'HOSE', 'stock', ${PRICE_SCALE_VN})
    `.execute(database);

    const vnRow = await sql<{ market: string; currency: string }>`
      SELECT market, currency FROM instruments WHERE symbol = ${VN_SYMBOL}
    `.execute(database);
    expect(vnRow.rows).toEqual([{ market: "vn", currency: "VND" }]);
  });

  it.each([
    { market: "NASDAQ", symbol: US_SYMBOL },
    { market: "NYSE", symbol: NYSE_SYMBOL },
  ])("accepts $market orders for $symbol", async ({ market, symbol }) => {
    const order = await sql<{ market: string; symbol: string }>`
      INSERT INTO orders (
        account_id, client_order_id, symbol, market, side, type, qty, limit_price, hold_price,
        held_cash_remaining, request_fingerprint, placed_at, eligible_from, trading_date
      ) VALUES (
        ${internationalAccountId}, ${`us-ord-${market}`}, ${symbol}, ${market}, 'buy', 'LO',
        ${ORDER_QTY}, ${LIMIT_PRICE_CENTS}, ${HOLD_PRICE_CENTS}, ${HELD_CASH_CENTS},
        'fp-us-1', '2030-07-15T14:00:00Z', '2030-07-15T14:00:00Z', ${TRADING_DATE}
      ) RETURNING market, symbol
    `.execute(database);
    expect(order.rows).toEqual([{ market, symbol }]);
  });
});

describe("market_rule_sets US seeds", () => {
  it("seeds US, US_FEES and CORPORATE_US market_rule_sets", async () => {
    const rows = await sql<{ scope: string; effective_from: string }>`
      SELECT scope, effective_from::text AS effective_from
      FROM market_rule_sets
      WHERE scope IN ('US', 'US_FEES', 'CORPORATE_US')
      ORDER BY scope
    `.execute(database);
    expect(rows.rows).toEqual([
      { scope: "CORPORATE_US", effective_from: "2000-01-01" },
      { scope: "US", effective_from: "2000-01-01" },
      { scope: "US_FEES", effective_from: "2000-01-01" },
    ]);
  });
});

describe("ohlcv_15m_delayed hypertable", () => {
  it("partitions delayed bars by timestamp with the same seven-day chunks as one-minute bars", async () => {
    const dimensions = await sql<{ same_interval: boolean; seven_days: boolean }>`
      SELECT delayed.time_interval = minute_bars.time_interval AS same_interval,
             delayed.time_interval = INTERVAL '7 days' AS seven_days
      FROM timescaledb_information.dimensions delayed
      JOIN timescaledb_information.dimensions minute_bars USING (hypertable_schema, column_name)
      WHERE delayed.hypertable_schema = 'public' AND delayed.column_name = 'ts'
        AND delayed.hypertable_name = 'ohlcv_15m_delayed' AND minute_bars.hypertable_name = 'ohlcv_1m'
    `.execute(database);
    expect(dimensions.rows).toEqual([{ same_interval: true, seven_days: true }]);
  });

  it("enforces price bounds and nonnegative volume on delayed bars", async () => {
    await sql`
      INSERT INTO ohlcv_15m_delayed (symbol, ts, open, high, low, close, volume)
      VALUES (${US_SYMBOL}, '2030-07-15T13:30:00Z', ${BAR_OPEN}, ${BAR_HIGH}, ${BAR_LOW}, ${BAR_CLOSE}, ${BAR_VOLUME})
    `.execute(database);

    await expect(
      sql`
        INSERT INTO ohlcv_15m_delayed (symbol, ts, open, high, low, close, volume)
        VALUES (${US_SYMBOL}, '2030-07-15T13:45:00Z', ${BAR_OPEN}, ${BAR_LOW}, ${BAR_HIGH}, ${BAR_CLOSE}, ${BAR_VOLUME})
      `.execute(database),
    ).rejects.toMatchObject(CHECK_VIOLATION);
    await expect(
      sql`
        INSERT INTO ohlcv_15m_delayed (symbol, ts, open, high, low, close, volume)
        VALUES (${US_SYMBOL}, '2030-07-15T14:00:00Z', ${BAR_OPEN}, ${BAR_HIGH}, ${BAR_LOW}, ${BAR_CLOSE}, -1)
      `.execute(database),
    ).rejects.toMatchObject(CHECK_VIOLATION);
  });
});

describe("fx_rates and fx_orders", () => {
  it("creates fx_rates and fx_orders and rejects from_currency = to_currency", async () => {
    await sql`
      INSERT INTO fx_rates (pair, ts, rate, source)
      VALUES ('EURUSD', '2030-07-15T14:00:00Z', 1.08500000, 'intl-schema-test')
    `.execute(database);

    await expect(
      sql`
        INSERT INTO fx_rates (pair, ts, rate, source)
        VALUES ('EURUSD', '2030-07-15T14:15:00Z', 0, 'intl-schema-test')
      `.execute(database),
    ).rejects.toMatchObject(CHECK_VIOLATION);

    await expect(
      sql`
        INSERT INTO fx_orders (
          account_id, client_order_id, from_currency, to_currency, amount_from, status, placed_at
        ) VALUES (
          ${internationalAccountId}, 'fx-same', 'USD', 'USD', ${FX_AMOUNT_FROM}, 'pending', '2030-07-15T14:00:00Z'
        )
      `.execute(database),
    ).rejects.toMatchObject(CHECK_VIOLATION);

    await sql`
      INSERT INTO fx_orders (
        account_id, client_order_id, from_currency, to_currency, amount_from, status, placed_at
      ) VALUES (
        ${internationalAccountId}, 'fx-ok', 'USD', 'EUR', ${FX_AMOUNT_FROM}, 'pending', '2030-07-15T14:00:00Z'
      )
    `.execute(database);
  });
});

describe("corporate_actions yahoo and split", () => {
  it("allows yahoo source and split kind in corporate_actions", async () => {
    await sql`
      INSERT INTO corporate_actions (symbol, kind, ex_date, ratio_numerator, ratio_denominator, source, status)
      VALUES (${US_SYMBOL}, 'split', '2030-07-20', ${SPLIT_NUMERATOR}, ${SPLIT_DENOMINATOR}, 'yahoo', 'single_source')
    `.execute(database);

    const row = await sql<{ kind: string; kind_class: string; source: string }>`
      SELECT kind, kind_class, source FROM corporate_actions WHERE symbol = ${US_SYMBOL}
    `.execute(database);
    expect(row.rows).toEqual([{ kind: "split", kind_class: "shares", source: "yahoo" }]);
  });
});
