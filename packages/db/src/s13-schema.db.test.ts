import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// eslint-disable-next-line unicorn/prevent-abbreviations -- createDb/closeDb are the cross-package API names
import { closeDb, createDb } from "./client.js";

const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const db = createDb(TEST_DATABASE_URL);
const TEST_EMAIL = "s13-schema@gemtrade.test";
const TEST_SYMBOL = "S13DB";
const TRADING_DATE = "2030-03-04";
const AT = new Date("2030-03-04T03:00:00.000Z");
const OVER_LIMIT = 201;
const OVER_NOTE = 2001;
let userId = "";
let accountId = "";
let orderId = "";

async function cleanup(): Promise<void> {
  await db.deleteFrom("users").where("email", "=", TEST_EMAIL).execute();
  await db.deleteFrom("instruments").where("symbol", "=", TEST_SYMBOL).execute();
}

beforeAll(async () => {
  await cleanup();
  await db.insertInto("instruments").values({ symbol: TEST_SYMBOL, exchange: "HOSE", kind: "stock", price_scale: 0 }).execute();
  const user = await db.insertInto("users").values({ email: TEST_EMAIL, password_hash: "hash", nickname: "s13schema", terms_accepted_at: AT }).returning("id").executeTakeFirstOrThrow();
  userId = user.id;
  const account = await db.insertInto("paper_accounts").values({ user_id: userId, kind: "base", purpose: "personal", initial_cash: 1_000_000_000 }).returning("id").executeTakeFirstOrThrow();
  accountId = account.id;
  const order = await db.insertInto("orders").values({
    account_id: accountId, client_order_id: "s13-schema", symbol: TEST_SYMBOL, market: "HOSE", side: "buy",
    type: "LO", qty: 100, limit_price: 44_500, hold_price: 44_500, request_fingerprint: "s13-schema",
    placed_at: AT, eligible_from: AT, trading_date: TRADING_DATE,
  }).returning("id").executeTakeFirstOrThrow();
  orderId = order.id;
});

afterAll(async () => {
  await cleanup();
  await closeDb(db);
});

describe("S13 chart layout and journal constraints", () => {
  it("rejects 201 drawings by a database check", async () => {
    await expect(sql`INSERT INTO chart_layouts (user_id, symbol, instrument_symbol, layout, drawing_count)
      VALUES (${userId}, ${TEST_SYMBOL}, ${TEST_SYMBOL}, '{}'::jsonb, ${OVER_LIMIT})`.execute(db)).rejects.toMatchObject({ code: "23514" });
  });

  it("rejects an empty note tag", async () => {
    await expect(sql`INSERT INTO order_journal_notes (order_id, account_id, tag)
      VALUES (${orderId}, ${accountId}, '')`.execute(db)).rejects.toMatchObject({ code: "23514" });
  });

  it("rejects a reason longer than 2000 characters", async () => {
    await expect(sql`INSERT INTO order_journal_notes (order_id, account_id, reason)
      VALUES (${orderId}, ${accountId}, ${"x".repeat(OVER_NOTE)})`.execute(db)).rejects.toMatchObject({ code: "23514" });
  });

  it("deleting an order cascades its note", async () => {
    await sql`INSERT INTO order_journal_notes (order_id, account_id, reason)
      VALUES (${orderId}, ${accountId}, 'Kỷ luật')`.execute(db);
    await db.deleteFrom("orders").where("id", "=", orderId).execute();
    const result = await sql<{ count: number }>`SELECT count(*)::integer AS count FROM order_journal_notes WHERE order_id = ${orderId}`.execute(db);
    expect(result.rows[0]?.count).toBe(0);
  });
});
