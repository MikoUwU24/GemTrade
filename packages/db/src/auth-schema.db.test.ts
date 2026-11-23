import { afterAll, afterEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
// eslint-disable-next-line unicorn/prevent-abbreviations -- createDb/closeDb are the cross-package API names fixed by the P1c plan
import { closeDb, createDb } from "./client.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const db = createDb(TEST_DATABASE_URL);
const TEST_EMAIL_DOMAIN = "@auth-schema.test";
const TEST_SYMBOL = "ZZAUTH1";
const TOKEN_TTL_MS = 60_000;
const OVERSIZED_NAME_LENGTH = 51;

const newUser = (email: string) => ({
  email,
  password_hash: "hash",
  nickname: "tester",
  terms_accepted_at: new Date(),
});

const insertUser = (email: string) =>
  db.insertInto("users").values(newUser(email)).returning("id").executeTakeFirstOrThrow();

const cleanup = async () => {
  await db.deleteFrom("users").where("email", "like", `%${TEST_EMAIL_DOMAIN}`).execute();
  await db.deleteFrom("instruments").where("symbol", "=", TEST_SYMBOL).execute();
};

afterAll(async () => {
  await closeDb(db);
});

describe("auth and watchlist constraints", () => {
  afterEach(cleanup);

  it("rejects emails that differ only by case", async () => {
    await insertUser(`A${TEST_EMAIL_DOMAIN}`);
    await expect(insertUser(`a${TEST_EMAIL_DOMAIN}`)).rejects.toThrow(/duplicate key/);
  });

  it("defaults role to user and rejects unknown roles", async () => {
    const { id } = await insertUser(`role${TEST_EMAIL_DOMAIN}`);
    const row = await db.selectFrom("users").select("role").where("id", "=", id).executeTakeFirstOrThrow();
    expect(row.role).toBe("user");
    await expect(
      db.updateTable("users").set({ role: "root" }).where("id", "=", id).execute(),
    ).rejects.toThrow(/check constraint/);
  });
});

const seedUserWithDependents = async () => {
  const { id: userId } = await insertUser(`cascade${TEST_EMAIL_DOMAIN}`);
  await db
    .insertInto("instruments")
    .values({ symbol: TEST_SYMBOL, exchange: "HOSE", kind: "stock", price_scale: 2 })
    .execute();
  await db.insertInto("sessions").values({ user_id: userId, token_hash: "s-hash" }).execute();
  await db
    .insertInto("auth_tokens")
    .values({
      token_hash: "t-hash",
      user_id: userId,
      purpose: "verify_email",
      expires_at: new Date(Date.now() + TOKEN_TTL_MS),
    })
    .execute();
  const watchlist = await db
    .insertInto("watchlists")
    .values({ user_id: userId, name: "Main" })
    .returning(["id", "version"])
    .executeTakeFirstOrThrow();
  expect(watchlist.version).toBe(1);
  await db
    .insertInto("watchlist_items")
    .values({ watchlist_id: watchlist.id, symbol: TEST_SYMBOL, position: 0 })
    .execute();

  return { userId, watchlistId: watchlist.id };
};

describe("cascade deletes", () => {
  afterEach(cleanup);

  it("cascades user deletion to sessions, tokens and watchlists", async () => {
    const { userId, watchlistId } = await seedUserWithDependents();

    await db.deleteFrom("users").where("id", "=", userId).execute();

    const counts = await sql<{ n: number }>`
      SELECT (SELECT count(*) FROM sessions WHERE user_id = ${userId})
           + (SELECT count(*) FROM auth_tokens WHERE user_id = ${userId})
           + (SELECT count(*) FROM watchlists WHERE user_id = ${userId})
           + (SELECT count(*) FROM watchlist_items WHERE watchlist_id = ${watchlistId}) AS n`.execute(db);
    expect(counts.rows[0]?.n).toBe(0);
  });

  it("rejects an unknown token purpose and an out-of-range watchlist name", async () => {
    const { id: userId } = await insertUser(`checks${TEST_EMAIL_DOMAIN}`);
    await expect(
      db
        .insertInto("auth_tokens")
        .values({ token_hash: "bad", user_id: userId, purpose: "other" as never, expires_at: new Date() })
        .execute(),
    ).rejects.toThrow(/check constraint/);
    await expect(
      db.insertInto("watchlists").values({ user_id: userId, name: "" }).execute(),
    ).rejects.toThrow(/check constraint/);
    await expect(
      db.insertInto("watchlists").values({ user_id: userId, name: "x".repeat(OVERSIZED_NAME_LENGTH) }).execute(),
    ).rejects.toThrow(/check constraint/);
  });
});
