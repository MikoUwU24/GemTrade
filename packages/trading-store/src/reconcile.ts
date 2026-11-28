import type { DB } from "@gemtrade/db";
import { CASH_UNIT } from "@gemtrade/trading-core";
import { type Kysely, sql } from "kysely";

export interface ProjectionMismatch {
  readonly bucket: string;
  readonly unit: string;
  readonly ledger: number;
  readonly projection: number;
}

export async function reconcileAccount(
  db: Kysely<DB>,
  accountId: string,
): Promise<ProjectionMismatch[]> {
  const [ledgerRows, cashRow, positionRows] = await Promise.all([
    db
      .selectFrom("ledger_postings")
      .select(["bucket", "unit", sql<number>`sum(amount)::bigint`.as("total")])
      .where("account_id", "=", accountId)
      .groupBy(["bucket", "unit"])
      .execute(),
    db
      .selectFrom("cash_balances")
      .select(["available", "held"])
      .where("account_id", "=", accountId)
      .executeTakeFirst(),
    db
      .selectFrom("positions")
      .select(["symbol", "qty_available", "qty_held", "qty_pending"])
      .where("account_id", "=", accountId)
      .execute(),
  ]);

  const ledgerMap = new Map<string, number>();
  for (const row of ledgerRows) {
    ledgerMap.set(`${row.bucket}|${row.unit}`, Number(row.total));
  }

  const projectionMap = new Map<string, number>();
  if (cashRow !== undefined) {
    projectionMap.set(`cash.available|${CASH_UNIT}`, cashRow.available);
    projectionMap.set(`cash.held|${CASH_UNIT}`, cashRow.held);
  }
  for (const pos of positionRows) {
    projectionMap.set(`sec.available|${pos.symbol}`, pos.qty_available);
    projectionMap.set(`sec.held|${pos.symbol}`, pos.qty_held);
    projectionMap.set(`sec.pending|${pos.symbol}`, pos.qty_pending);
  }

  const allKeys = new Set([...ledgerMap.keys(), ...projectionMap.keys()]);
  const mismatches: ProjectionMismatch[] = [];
  for (const key of allKeys) {
    const ledger = ledgerMap.get(key) ?? 0;
    const projection = projectionMap.get(key) ?? 0;
    if (ledger !== projection) {
      const [bucket, unit] = key.split("|");
      mismatches.push({ bucket: bucket!, unit: unit!, ledger, projection });
    }
  }
  return mismatches;
}
