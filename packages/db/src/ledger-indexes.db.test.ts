import { sql } from "kysely";
import { afterAll, describe, expect, it } from "vitest";

// eslint-disable-next-line unicorn/prevent-abbreviations -- createDb/closeDb are the cross-package API names
import { closeDb, createDb } from "./client.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const db = createDb(TEST_DATABASE_URL);

afterAll(async () => {
  await closeDb(db);
});

describe("ledger indexes (review m9)", () => {
  it("ledger_journals has an index on account_id for the user-purge cascade and per-account queries", async () => {
    const result = await sql<{ indexdef: string }>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'ledger_journals' AND indexname = 'ledger_journals_account'
    `.execute(db);
    expect(result.rows.map((row) => row.indexdef)).toEqual([
      "CREATE INDEX ledger_journals_account ON public.ledger_journals USING btree (account_id)",
    ]);
  });

  it("ledger_journals has an index on (ref_type, ref_id) for the corporate-action applied guard", async () => {
    const result = await sql<{ indexdef: string }>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'ledger_journals' AND indexname = 'ledger_journals_ref'
    `.execute(db);
    expect(result.rows.map((row) => row.indexdef)).toEqual([
      "CREATE INDEX ledger_journals_ref ON public.ledger_journals USING btree (ref_type, ref_id)",
    ]);
  });
});
