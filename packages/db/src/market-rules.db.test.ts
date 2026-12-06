import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { afterAll, describe, expect, it } from "vitest";

// eslint-disable-next-line unicorn/prevent-abbreviations -- createDb/closeDb are the cross-package API names
import { closeDb, createDb } from "./client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_PATH = resolve(HERE, "../../contracts/market-rules/seed.json");

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const db = createDb(TEST_DATABASE_URL);

describe("market_rule_sets", () => {
  afterAll(async () => {
    await closeDb(db);
  });

  it("seeded rows equal packages/contracts/market-rules/seed.json", async () => {
    const rows = await db
      .selectFrom("market_rule_sets")
      .select(["scope", "effective_from", "params"])
      .orderBy("scope")
      .execute();
    const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
    const parsedRows = marketRulesSeedSchema.parse(
      rows.map((row) => ({
        scope: row.scope,
        effectiveFrom: row.effective_from,
        params: row.params,
      })),
    );
    expect(parsedRows).toEqual([...seed].sort((left, right) => left.scope.localeCompare(right.scope)));
  });

  it("rejects a second row with the same scope and effective_from", async () => {
    await expect(
      db
        .insertInto("market_rule_sets")
        .values({ scope: "FEES", effective_from: "2000-01-01", params: "{}" })
        .execute(),
    ).rejects.toThrow(/duplicate key/);
  });
});
