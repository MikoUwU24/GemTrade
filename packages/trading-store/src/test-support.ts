import { type DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

export const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const MAX_NICKNAME_LENGTH = 30;
const VN30F_MULTIPLIER = 100_000;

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
    readonly priceScale?: number;
  },
): Promise<void> {
  await db
    .insertInto("instruments")
    .values({
      symbol: input.symbol,
      exchange: input.exchange,
      kind: input.kind,
      price_scale: input.priceScale ?? 0,
      status: "listed",
    })
    .onConflict((oc) => oc.column("symbol").doNothing())
    .execute();
}

export async function createTestFutureContract(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly lastTradingDate: string },
): Promise<void> {
  await createTestInstrument(db, {
    symbol: "VN30",
    exchange: "INDEX",
    kind: "index",
    priceScale: 2,
  });
  await createTestInstrument(db, {
    symbol: input.symbol,
    exchange: "HNX",
    kind: "future",
    priceScale: 1,
  });
  await db
    .insertInto("future_details")
    .values({
      symbol: input.symbol,
      underlying_index: "VN30",
      contract_month: input.lastTradingDate,
      last_trading_date: input.lastTradingDate,
      multiplier: VN30F_MULTIPLIER,
    })
    .onConflict((oc) => oc.column("symbol").doNothing())
    .execute();
}

export async function createTestWarrant(
  db: Kysely<DB>,
  input: {
    readonly symbol: string;
    readonly underlying: string;
    readonly exercisePrice: number;
    readonly conversionRatio: string;
    readonly maturityDate: string;
    readonly lastTradingDate: string;
  },
): Promise<void> {
  await createTestInstrument(db, {
    symbol: input.symbol,
    exchange: "HOSE",
    kind: "cw",
    priceScale: 0,
  });
  await db
    .insertInto("cw_details")
    .values({
      symbol: input.symbol,
      underlying: input.underlying,
      issuer: "SSI",
      exercise_price: input.exercisePrice,
      conversion_ratio: input.conversionRatio,
      maturity_date: input.maturityDate,
      last_trading_date: input.lastTradingDate,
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
  await db.deleteFrom("corporate_actions").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db
    .deleteFrom("corporate_action_observations")
    .where("symbol", "like", `${symbolPrefix}%`)
    .execute();
  await db.deleteFrom("instrument_settlements").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("cw_details").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("future_details").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("futures_positions").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("ohlcv_1d_raw").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("reference_prices").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("ohlcv_1d").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("ohlcv_1m").where("symbol", "like", `${symbolPrefix}%`).execute();
  await db.deleteFrom("instruments").where("symbol", "like", `${symbolPrefix}%`).execute();
}
