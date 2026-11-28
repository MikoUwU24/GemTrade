import { type DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

export const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const MAX_NICKNAME_LENGTH = 30;

export async function createVerifiedTestUser(db: Kysely<DB>, email: string): Promise<string> {
  const row = await db
    .insertInto("users")
    .values({
      email,
      password_hash: "test-hash",
      nickname: email.split("@")[0]?.slice(0, MAX_NICKNAME_LENGTH) ?? "tester",
      email_verified_at: new Date(),
      terms_accepted_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

export async function createTestInstrument(
  db: Kysely<DB>,
  input: {
    readonly symbol: string;
    readonly exchange: "HOSE" | "HNX" | "UPCOM" | "INDEX";
    readonly kind: "stock" | "etf" | "cw" | "future" | "index";
  },
): Promise<void> {
  await db
    .insertInto("instruments")
    .values({
      symbol: input.symbol,
      exchange: input.exchange,
      kind: input.kind,
      price_scale: 0,
      status: "listed",
    })
    .onConflict((oc) => oc.column("symbol").doNothing())
    .execute();
}

export async function deleteTestUsers(db: Kysely<DB>, emailDomain: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL gemtrade.allow_ledger_delete = 'on'`.execute(trx);
    await trx.deleteFrom("users").where("email", "like", `%@${emailDomain}`).execute();
  });
}

export async function deleteTestInstruments(db: Kysely<DB>, symbolPrefix: string): Promise<void> {
  await db.deleteFrom("reference_prices").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("ohlcv_1d").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("ohlcv_1m").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("instruments").where("symbol", "like", `${symbolPrefix}%`).execute();
}
