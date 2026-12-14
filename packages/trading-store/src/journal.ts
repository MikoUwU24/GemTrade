import type { DB } from "@gemtrade/db";
import { basePolicy, isBalanced, type PostingDraft, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import { sql, type Transaction } from "kysely";

import { applyWalletProjection } from "./wallets.js";

export type JournalKind =
  | "account_open"
  | "order_hold"
  | "order_fill"
  | "order_release"
  | "fx_hold"
  | "fx_fill"
  | "fx_release"
  | "settlement"
  | "corporate_action"
  | "instrument_expiry"
  | "futures_mtm"
  | "futures_settlement";

export interface JournalDraft {
  readonly accountId: string;
  readonly kind: JournalKind;
  readonly refType: "account" | "order" | "corporate_action" | "instrument" | "fx_order";
  readonly refId: string;
  readonly tradingDate: string;
  readonly occurredAt: Date;
  readonly idempotencyKey: string;
  readonly postings: readonly PostingDraft[];
}

export class UnbalancedJournalError extends Error {
  constructor(idempotencyKey: string) {
    super(`Refusing to post unbalanced journal ${idempotencyKey}`);
    this.name = "UnbalancedJournalError";
  }
}

const ZERO_ROWS = 0n;

async function applyCashProjection(trx: Transaction<DB>, posting: PostingDraft): Promise<void> {
  const availableDelta = posting.bucket === "cash.available" ? posting.amount : 0;
  const heldDelta = posting.bucket === "cash.held" ? posting.amount : 0;
  const updated = await trx
    .updateTable("cash_balances")
    .set({
      available: sql`cash_balances.available + ${availableDelta}`,
      held: sql`cash_balances.held + ${heldDelta}`,
      updated_at: sql`now()`,
    })
    .where("account_id", "=", posting.accountId)
    .executeTakeFirst();

  if (updated.numUpdatedRows === ZERO_ROWS) {
    await trx
      .insertInto("cash_balances")
      .values({ account_id: posting.accountId, available: availableDelta, held: heldDelta })
      .execute();
  }
}

async function applyPositionProjection(
  trx: Transaction<DB>,
  posting: PostingDraft,
): Promise<void> {
  const availableDelta = posting.bucket === "sec.available" ? posting.amount : 0;
  const heldDelta = posting.bucket === "sec.held" ? posting.amount : 0;
  const pendingDelta = posting.bucket === "sec.pending" ? posting.amount : 0;
  const updated = await trx
    .updateTable("positions")
    .set({
      qty_available: sql`positions.qty_available + ${availableDelta}`,
      qty_held: sql`positions.qty_held + ${heldDelta}`,
      qty_pending: sql`positions.qty_pending + ${pendingDelta}`,
      updated_at: sql`now()`,
    })
    .where("account_id", "=", posting.accountId)
    .where("symbol", "=", posting.unit)
    .executeTakeFirst();

  if (updated.numUpdatedRows === ZERO_ROWS) {
    await trx
      .insertInto("positions")
      .values({
        account_id: posting.accountId,
        symbol: posting.unit,
        qty_available: availableDelta,
        qty_held: heldDelta,
        qty_pending: pendingDelta,
        avg_cost: 0,
      })
      .execute();
  }
}

async function applyFuturesCashProjection(
  trx: Transaction<DB>,
  posting: PostingDraft,
): Promise<void> {
  const updated = await trx
    .updateTable("futures_balances")
    .set({
      cash: sql`futures_balances.cash + ${posting.amount}`,
      updated_at: sql`now()`,
    })
    .where("account_id", "=", posting.accountId)
    .executeTakeFirst();

  if (updated.numUpdatedRows === ZERO_ROWS) {
    await trx
      .insertInto("futures_balances")
      .values({ account_id: posting.accountId, cash: posting.amount })
      .execute();
  }
}

async function applyFuturesPositionProjection(
  trx: Transaction<DB>,
  posting: PostingDraft,
): Promise<void> {
  const updated = await trx
    .updateTable("futures_positions")
    .set({
      net_qty: sql`futures_positions.net_qty + ${posting.amount}`,
      updated_at: sql`now()`,
    })
    .where("account_id", "=", posting.accountId)
    .where("symbol", "=", posting.unit)
    .executeTakeFirst();

  if (updated.numUpdatedRows === ZERO_ROWS) {
    await trx
      .insertInto("futures_positions")
      .values({
        account_id: posting.accountId,
        symbol: posting.unit,
        net_qty: posting.amount,
        avg_price: 0,
      })
      .execute();
  }
}

async function applyPostingProjection(
  trx: Transaction<DB>,
  posting: PostingDraft,
  occurredAt: Date,
): Promise<void> {
  if (posting.bucket === "cash.available" || posting.bucket === "cash.held") {
    if (posting.unit === basePolicy.cashUnit) await applyCashProjection(trx, posting);
    else await applyWalletProjection(trx, posting, occurredAt);
  } else if (
    posting.bucket === "sec.available" ||
    posting.bucket === "sec.held" ||
    posting.bucket === "sec.pending"
  ) {
    await applyPositionProjection(trx, posting);
  } else if (posting.bucket === "fut.cash") {
    await applyFuturesCashProjection(trx, posting);
  } else if (posting.bucket === "fut.position") {
    await applyFuturesPositionProjection(trx, posting);
  }
}

export async function postJournal(trx: Transaction<DB>, journal: JournalDraft): Promise<boolean> {
  if (!isBalanced(journal.postings)) {
    throw new UnbalancedJournalError(journal.idempotencyKey);
  }
  const inserted = await trx
    .insertInto("ledger_journals")
    .values({
      account_id: journal.accountId,
      kind: journal.kind,
      ref_type: journal.refType,
      ref_id: journal.refId,
      trading_date: journal.tradingDate,
      occurred_at: journal.occurredAt,
      idempotency_key: journal.idempotencyKey,
    })
    .onConflict((oc) => oc.column("idempotency_key").doNothing())
    .returning("id")
    .executeTakeFirst();

  if (inserted === undefined) {
    return false;
  }

  await trx
    .insertInto("ledger_postings")
    .values(
      journal.postings.map((posting) => ({
        journal_id: inserted.id,
        account_id: posting.accountId,
        bucket: posting.bucket,
        unit: posting.unit,
        amount: posting.amount,
        available_on: posting.availableOn,
      })),
    )
    .execute();

  for (const posting of journal.postings) {
    if (posting.accountId === SYSTEM_ACCOUNT_ID) continue;
    await applyPostingProjection(trx, posting, journal.occurredAt);
  }
  return true;
}
