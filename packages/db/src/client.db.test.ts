import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
// eslint-disable-next-line unicorn/prevent-abbreviations -- createDb/closeDb are the cross-package API names fixed by the P1c plan
import { closeDb, createDb } from "./client.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const db = createDb(TEST_DATABASE_URL);

describe("createDb", () => {
  beforeAll(async () => {
    await db.deleteFrom("instruments").where("symbol", "=", "ZZDB1").execute();
    await db
      .insertInto("instruments")
      .values({ symbol: "ZZDB1", exchange: "HOSE", kind: "stock", price_scale: 2 })
      .execute();
  });

  afterAll(async () => {
    await db.deleteFrom("instruments").where("symbol", "=", "ZZDB1").execute();
    await closeDb(db);
  });

  it("reads instruments table", async () => {
    const rows = await db
      .selectFrom("instruments")
      .selectAll()
      .where("symbol", "=", "ZZDB1")
      .execute();
    expect(rows).toHaveLength(1);
    expect(typeof rows[0]?.price_scale).toBe("number");
  });

  it("parses bigint as number", async () => {
    const { rows } = await sql<{ n: number }>`SELECT 9007199254740991::bigint AS n`.execute(db);
    expect(rows[0]?.n).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("rejects bigint beyond the safe integer range", async () => {
    await expect(sql`SELECT 9007199254740992::bigint AS n`.execute(db)).rejects.toThrow(
      /safe integer/,
    );
  });
});
