import type { DB } from "@gemtrade/db";
import { CASH_UNIT } from "@gemtrade/trading-core";
import { type Kysely, sql } from "kysely";

export interface ProjectionMismatch {
  readonly bucket: string;
  readonly unit: string;
  readonly ledger: number;
  readonly projection: number;
}

const OPEN_STATUSES = ["open", "partially_filled"] as const;

function ledgerHolds(ledgerRows: readonly { bucket: string; unit: string; total: number }[]): Map<string, number> {
  const holds = new Map<string, number>();
  for (const row of ledgerRows) {
    if (row.bucket === "cash.held") holds.set(`orders.held_cash|${row.unit}`, Number(row.total));
    if (row.bucket === "sec.held") holds.set(`orders.held_qty|${row.unit}`, Number(row.total));
  }
  return holds;
}

/**
 * Held buckets must equal what open orders still reserve: Σ held_cash_remaining
 * of open buys = ledger cash.held, Σ unfilled qty of open sells = ledger
 * sec.held per symbol. Reported as buckets `orders.held_cash` / `orders.held_qty`
 * with `ledger` = ledger total and `projection` = the open-order sum.
 */
async function openOrderMismatches(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly ledgerRows: readonly { bucket: string; unit: string; total: number }[] },
): Promise<ProjectionMismatch[]> {
  const openOrders = await db
    .selectFrom("orders")
    .select(["side", "symbol", "held_cash_remaining", "qty", "filled_qty"])
    .where("account_id", "=", input.accountId)
    .where("status", "in", [...OPEN_STATUSES])
    .execute();
  const reserved = new Map<string, number>();
  const add = (key: string, amount: number) => reserved.set(key, (reserved.get(key) ?? 0) + amount);
  for (const order of openOrders) {
    if (order.side === "buy") add(`orders.held_cash|${CASH_UNIT}`, order.held_cash_remaining);
    else add(`orders.held_qty|${order.symbol}`, order.qty - order.filled_qty);
  }
  return diffMaps(ledgerHolds(input.ledgerRows), reserved);
}

function diffMaps(ledgerMap: ReadonlyMap<string, number>, projectionMap: ReadonlyMap<string, number>): ProjectionMismatch[] {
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

  const rows = ledgerRows.map((row) => ({ bucket: row.bucket, unit: row.unit, total: Number(row.total) }));
  return [...diffMaps(ledgerMap, projectionMap), ...(await openOrderMismatches(db, { accountId, ledgerRows: rows }))];
}