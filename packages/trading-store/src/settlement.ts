import { isInternationalMarket, type Market, splitMarketSymbol } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { basePolicy, dueSettlementLots, internationalPolicy, type PendingLot } from "@gemtrade/trading-core";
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

/**
 * International accounts hold lots of several markets whose dates run in different time zones, so a
 * market's trigger only settles its own symbols; without `market` every lot is considered (VN, tests).
 */
function lotsOfMarket(lots: readonly PendingLot[], market: Market | undefined): readonly PendingLot[] {
  if (market === undefined || !isInternationalMarket(market)) return lots;
  return lots.filter((lot) => splitMarketSymbol(lot.symbol).market === market);
}

export async function settleAccount(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly tradingDate: string; readonly now: Date; readonly market?: Market },
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, input.accountId);
    const pendingLots = lotsOfMarket(await listPendingLots(trx, input.accountId), input.market);
    const dueLots = dueSettlementLots([...pendingLots], input.tradingDate);
    if (dueLots.length === 0) {
      return false;
    }
    const policy = account.kind === "international" ? internationalPolicy : basePolicy;
    const postings = policy.settlementPostings({ accountId: input.accountId, dueLots });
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

async function listPendingAccountIds(db: Kysely<DB>, market?: Market): Promise<readonly string[]> {
  if (market === undefined) {
    const rows = await db
      .selectFrom("positions")
      .select("account_id")
      .distinct()
      .where("qty_pending", ">", 0)
      .execute();
    return rows.map((row) => row.account_id);
  }
  const rows = await db
    .selectFrom("positions")
    .innerJoin("paper_accounts", "paper_accounts.id", "positions.account_id")
    .select("positions.account_id")
    .distinct()
    .where("positions.qty_pending", ">", 0)
    .where("paper_accounts.kind", isInternationalMarket(market) ? "=" : "<>", "international")
    .execute();
  return rows.map((row) => row.account_id);
}

export async function settleDueSecurities(
  db: Kysely<DB>,
  input: { readonly tradingDate: string; readonly now: Date; readonly market?: Market },
): Promise<{ readonly accountsChecked: number; readonly journalsPosted: number }> {
  const accountIds = await listPendingAccountIds(db, input.market);

  let journalsPosted = 0;
  for (const accountId of accountIds) {
    const posted = await settleAccount(db, {
      accountId,
      tradingDate: input.tradingDate,
      now: input.now,
      ...(input.market === undefined ? {} : { market: input.market }),
    });
    if (posted) {
      journalsPosted += 1;
    }
  }
  return { accountsChecked: accountIds.length, journalsPosted };
}
