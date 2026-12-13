import type { DB } from "@gemtrade/db";
import { assertSafeInt, basePolicy, derivativesPolicy, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import { type Kysely, sql } from "kysely";

export interface ProjectionMismatch {
  readonly bucket: string;
  readonly unit: string;
  readonly ledger: number;
  readonly projection: number;
}

export interface AccountMismatch extends ProjectionMismatch {
  readonly accountId: string;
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
 * Held buckets must equal what open orders still reserve: open buys plus
 * pending FX debits = cash.held per currency, Σ unfilled qty of open sells = ledger
 * sec.held per symbol. Reported as buckets `orders.held_cash` / `orders.held_qty`
 * with `ledger` = ledger total and `projection` = the open-order sum.
 */
async function openOrderMismatches(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly ledgerRows: readonly { bucket: string; unit: string; total: number }[] },
): Promise<ProjectionMismatch[]> {
  const openOrders = await db
    .selectFrom("orders")
    .innerJoin("instruments", "instruments.symbol", "orders.symbol")
    .select(["orders.side", "orders.symbol", "orders.held_cash_remaining", "orders.qty", "orders.filled_qty", "instruments.currency"])
    .where("orders.account_id", "=", input.accountId)
    .where("orders.market", "<>", "DERIVATIVES")
    .where("orders.status", "in", [...OPEN_STATUSES])
    .execute();
  const pendingExchanges = await db
    .selectFrom("fx_orders")
    .select(["from_currency", "amount_from"])
    .where("account_id", "=", input.accountId)
    .where("status", "=", "pending")
    .execute();
  const reserved = new Map<string, number>();
  const add = (key: string, amount: number) => reserved.set(key, assertSafeInt((reserved.get(key) ?? 0) + amount, key));
  for (const order of openOrders) {
    if (order.side === "buy") add(`orders.held_cash|${order.currency}`, order.held_cash_remaining);
    else add(`orders.held_qty|${order.symbol}`, order.qty - order.filled_qty);
  }
  for (const exchange of pendingExchanges) {
    add(`orders.held_cash|${exchange.from_currency}`, exchange.amount_from);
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

function loadAccountProjectionData(db: Kysely<DB>, accountId: string) {
  return Promise.all([
    db
      .selectFrom("ledger_postings")
      .select(["bucket", "unit", sql<number>`sum(amount)::bigint`.as("total")])
      .where("account_id", "=", accountId)
      .groupBy(["bucket", "unit"])
      .execute(),
    db.selectFrom("cash_balances")
      .select(["available", "held", sql<string>`${basePolicy.cashUnit}::text`.as("currency")])
      .where("account_id", "=", accountId)
      .unionAll(db.selectFrom("wallet_balances").select(["available", "held", "currency"]).where("account_id", "=", accountId))
      .execute(),
    db.selectFrom("positions").select(["symbol", "qty_available", "qty_held", "qty_pending"]).where("account_id", "=", accountId).execute(),
    db.selectFrom("futures_balances").select("cash").where("account_id", "=", accountId).executeTakeFirst(),
    db.selectFrom("futures_positions").select(["symbol", "net_qty"]).where("account_id", "=", accountId).execute(),
  ]);
}

/**
 * Reads the ledger, the projections and the open orders in one REPEATABLE READ snapshot:
 * a journal committing between separate reads (late fill, reset, lazy account open) would
 * otherwise show up as a mismatch, and a mismatch fails the nightly job (Ruling 8).
 */
export async function reconcileAccount(
  db: Kysely<DB>,
  accountId: string,
): Promise<ProjectionMismatch[]> {
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .setAccessMode("read only")
    .execute((trx) => reconcileAccountInSnapshot(trx, accountId));
}

async function reconcileAccountInSnapshot(
  db: Kysely<DB>,
  accountId: string,
): Promise<ProjectionMismatch[]> {
  const [ledgerRows, cashRows, positionRows, futCashRow, futPositionRows] =
    await loadAccountProjectionData(db, accountId);

  const ledgerMap = new Map<string, number>();
  for (const row of ledgerRows) {
    ledgerMap.set(`${row.bucket}|${row.unit}`, Number(row.total));
  }

  const projectionMap = new Map<string, number>();
  for (const cashRow of cashRows) {
    projectionMap.set(`cash.available|${cashRow.currency}`, cashRow.available);
    projectionMap.set(`cash.held|${cashRow.currency}`, cashRow.held);
  }
  for (const pos of positionRows) {
    projectionMap.set(`sec.available|${pos.symbol}`, pos.qty_available);
    projectionMap.set(`sec.held|${pos.symbol}`, pos.qty_held);
    projectionMap.set(`sec.pending|${pos.symbol}`, pos.qty_pending);
  }
  if (futCashRow !== undefined) {
    projectionMap.set(`fut.cash|${derivativesPolicy.cashUnit}`, futCashRow.cash);
  }
  for (const futPos of futPositionRows) {
    projectionMap.set(`fut.position|${futPos.symbol}`, futPos.net_qty);
  }

  const rows = ledgerRows.map((row) => ({ bucket: row.bucket, unit: row.unit, total: Number(row.total) }));
  return [...diffMaps(ledgerMap, projectionMap), ...(await openOrderMismatches(db, { accountId, ledgerRows: rows }))];
}

export async function reconcileAllAccounts(
  db: Kysely<DB>,
): Promise<{ readonly accountsChecked: number; readonly mismatches: readonly AccountMismatch[] }> {
  const accounts = await db
    .selectFrom("paper_accounts")
    .select("id")
    .where("id", "<>", SYSTEM_ACCOUNT_ID)
    .execute();

  const mismatches: AccountMismatch[] = [];
  for (const account of accounts) {
    const found = await reconcileAccount(db, account.id);
    for (const item of found) {
      mismatches.push({ accountId: account.id, ...item });
    }
  }
  return { accountsChecked: accounts.length, mismatches };
}
