import { WALLET_CURRENCIES, type WalletBalance } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { PostingDraft } from "@gemtrade/trading-core";
import { type Kysely, sql, type Transaction } from "kysely";

const ZERO_ROWS = 0n;

/** The account lock serializes writers. A negative delta fails CHECK before an INSERT can reach ON CONFLICT. */
export async function applyWalletProjection(
  trx: Transaction<DB>,
  posting: PostingDraft,
  occurredAt: Date,
): Promise<void> {
  const available = posting.bucket === "cash.available" ? posting.amount : 0;
  const held = posting.bucket === "cash.held" ? posting.amount : 0;
  const updated = await trx.updateTable("wallet_balances")
    .set({
      available: sql`available + ${available}`,
      held: sql`held + ${held}`,
      updated_at: occurredAt,
    })
    .where("account_id", "=", posting.accountId)
    .where("currency", "=", posting.unit)
    .executeTakeFirst();

  if (updated.numUpdatedRows === ZERO_ROWS) {
    await trx.insertInto("wallet_balances")
      .values({ account_id: posting.accountId, currency: posting.unit, available, held, updated_at: occurredAt })
      .execute();
  }
}

/** A wallet gets its first projection row on its first posting. Untouched wallets have zero balance. */
export async function readWallets(db: Kysely<DB>, accountId: string): Promise<WalletBalance[]> {
  const rows = await db.selectFrom("wallet_balances")
    .select(["currency", "available", "held"])
    .where("account_id", "=", accountId)
    .execute();

  return WALLET_CURRENCIES.map((currency) => {
    const balance = rows.find((row) => row.currency === currency);
    return { currency, available: balance?.available ?? 0, held: balance?.held ?? 0 };
  });
}
