import { sql, type ControlledTransaction } from "kysely";
import { afterAll, afterEach, beforeEach, expect, it } from "vitest";

import { closeDb as closeDatabase, createDb as createDatabase } from "./client.js";
import type { DB } from "./schema.js";

const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const db = createDatabase(TEST_DATABASE_URL);
const SYMBOL = "S14DB";
const CHECK_ERROR = { code: "23514" };
const UNIQUE_ERROR = { code: "23505" };
let transaction: ControlledTransaction<DB>;

beforeEach(async () => {
  transaction = await db.startTransaction().execute();
  await transaction.insertInto("instruments").values({
    symbol: SYMBOL, kind: "stock", exchange: "HOSE", price_scale: 0,
  }).execute();
});
afterEach(async () => { await transaction.rollback().execute(); });
afterAll(async () => { await closeDatabase(db); });

it("rejects a scheduled blog post with no publish time", async () => {
  await expect(sql`INSERT INTO blog_posts (slug, title, summary, body_md, category, status)
    VALUES ('s14-missing-time', 'Bài viết', '', '', 'guide', 'scheduled')`.execute(transaction)).rejects.toMatchObject(CHECK_ERROR);
});

it("accepts a 2 MiB image and rejects a size of 2 MiB plus one", async () => {
  await sql`INSERT INTO blog_images (sha256, mime, size_bytes, bytes)
    VALUES ('s14-allowed', 'image/png', 2097152, repeat('x', 2097152)::bytea)`.execute(transaction);
  await expect(sql`INSERT INTO blog_images (sha256, mime, size_bytes, bytes)
    VALUES ('s14-rejected', 'image/png', 2097153, repeat('x', 2097153)::bytea)`.execute(transaction)).rejects.toMatchObject(CHECK_ERROR);
});

it("keys daily foreign flows by symbol and date", async () => {
  const insert = (date: string) => sql`INSERT INTO foreign_flows_daily
    (symbol, date, buy_volume, buy_value, sell_volume, sell_value)
    VALUES (${SYMBOL}, ${date}, 10, 445000, 20, 890000)`.execute(transaction);
  await insert("2030-01-07");
  await insert("2030-01-08");
  await expect(insert("2030-01-07")).rejects.toMatchObject(UNIQUE_ERROR);
});

it("accepts shareholder fractions up to one and rejects more", async () => {
  await sql`INSERT INTO company_shareholders (symbol, owner_name, quantity, percentage, public_date)
    VALUES (${SYMBOL}, 'Một', 1000, 1, '2030-01-07')`.execute(transaction);
  await expect(sql`INSERT INTO company_shareholders (symbol, owner_name, quantity, percentage, public_date)
    VALUES (${SYMBOL}, 'Hai', 1001, 1.000001, '2030-01-07')`.execute(transaction)).rejects.toMatchObject(CHECK_ERROR);
});

it("defaults settings to no custom columns and onboarding pending", async () => {
  const user = await transaction.insertInto("users").values({
    email: "s14-schema@example.test", password_hash: "test", nickname: "s14schema", terms_accepted_at: new Date(),
  }).returning("id").executeTakeFirstOrThrow();
  const result = await sql`INSERT INTO user_settings (user_id, dashboard_layout)
    VALUES (${user.id}, '{}'::jsonb) RETURNING board_columns, onboarding_done`.execute(transaction);
  expect(result.rows).toEqual([{ board_columns: null, onboarding_done: false }]);
});
