import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type { DB } from "./schema.js";

const BIGINT_OID = 20;
const DATE_OID = 1082;

function parseBigintAsNumber(raw: string): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(
      `Postgres bigint ${raw} is outside the JS safe integer range; ` +
        "prices and volumes are expected to fit in 2^53-1. Check the source data.",
    );
  }
  return value;
}

function keepDateString(raw: string): string {
  return raw;
}

// Per-pool parser map: avoids mutating the global pg.types registry that other pg users share.
const poolTypes = {
  getTypeParser: ((oid: number, format?: "text" | "binary") => {
    if (oid === BIGINT_OID) return parseBigintAsNumber;
    // Keep 'YYYY-MM-DD' as-is: pg's default builds a local-midnight Date, shifting the day with host timezone.
    if (oid === DATE_OID) return keepDateString;
    return pg.types.getTypeParser(oid, format ?? "text");
  }) as typeof pg.types.getTypeParser,
};

// eslint-disable-next-line unicorn/prevent-abbreviations -- createDb/closeDb are the cross-package API names fixed by the P1c plan
export function createDb(connectionString: string): Kysely<DB> {
  const pool = new pg.Pool({ connectionString, types: poolTypes });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

// eslint-disable-next-line unicorn/prevent-abbreviations -- createDb/closeDb are the cross-package API names fixed by the P1c plan
export async function closeDb(db: Kysely<DB>): Promise<void> {
  await db.destroy();
}
