import type { DB } from "@gemtrade/db";
import { basePolicy, dueSettlementLots, type PendingLot } from "@gemtrade/trading-core";
import { type Kysely, sql, type Transaction } from "kysely";

import { lockAccount } from "./accounts.js";
import { postJournal } from "./journal.js";

export async function listPendingLots(
  db: Kysely<DB> | Transaction<DB>,
  accountId: string,
): Promise<PendingLot[]> {
  const rows = await db
    .selectFrom("ledger_postings")
    .select(["unit", "available_on", sql<number>`sum(amount)::bigint`.as("quantity")])
    .where("account_id", "=", accountId)
    .where("bucket", "=", "sec.pending")
    .where("available_on", "is not", null)
    .groupBy(["unit", "available_on"])
    .having(sql`sum(amount)`, ">", 0)
    .execute();

  return rows.map((row) => ({
    symbol: row.unit,
    availableOn: row.available_on!,
    quantity: Number(row.quantity),
  }));
}

export async function settleAccount(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly tradingDate: string; readonly now: Date },
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    const pendingLots = await listPendingLots(trx, input.accountId);
    const dueLots = dueSettlementLots(pendingLots, input.tradingDate);
    if (dueLots.length === 0) {
      return false;
    }
    const postings = basePolicy.settlementPostings({ accountId: input.accountId, dueLots });
    if (postings.length === 0) {
      return false;
    }
    return postJournal(trx, {
      accountId: input.accountId,
      kind: "settlement",
      refType: "account",
      refId: input.accountId,
      tradingDate: input.tradingDate,
      occurredAt: input.now,
      idempotencyKey: `settle:${input.accountId}:${input.tradingDate}`,
      postings,
    });
  });
}

export async function settleDueSecurities(
  db: Kysely<DB>,
  input: { readonly tradingDate: string; readonly now: Date },
): Promise<{ readonly accountsChecked: number; readonly journalsPosted: number }> {
  const rows = await db
    .selectFrom("positions")
    .select("account_id")
    .distinct()
    .where("qty_pending", ">", 0)
    .execute();

  let journalsPosted = 0;
  for (const row of rows) {
    const posted = await settleAccount(db, {
      accountId: row.account_id,
      tradingDate: input.tradingDate,
      now: input.now,
    });
    if (posted) {
      journalsPosted += 1;
    }
  }
  return { accountsChecked: rows.length, journalsPosted };
}
