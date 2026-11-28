import { BASE_INITIAL_CASH } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { openingPostings, tradingDateOf } from "@gemtrade/trading-core";
import { type Kysely, sql, type Transaction } from "kysely";

import { postJournal } from "./journal.js";

const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const LOCK_NOT_AVAILABLE_SQLSTATE = "55P03";

export interface LockedAccount {
  readonly id: string;
  readonly userId: string | null;
  readonly kind: "system" | "base" | "derivatives";
  readonly status: "active" | "frozen" | "closed";
  readonly initialCash: number;
}

export class AccountLockTimeout extends Error {
  constructor(accountId: string) {
    super(`Timed out waiting for lock on account ${accountId}`);
    this.name = "AccountLockTimeout";
  }
}

function isLockTimeoutError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === LOCK_NOT_AVAILABLE_SQLSTATE
  );
}

function toLockedAccount(row: {
  id: string;
  user_id: string | null;
  kind: string;
  status: string;
  initial_cash: number;
}): LockedAccount {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind as LockedAccount["kind"],
    status: row.status as LockedAccount["status"],
    initialCash: row.initial_cash,
  };
}

export async function lockAccount(
  trx: Transaction<DB>,
  accountId: string,
  options?: { readonly lockTimeoutMs?: number },
): Promise<LockedAccount> {
  const timeoutMs = options?.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  await sql`SELECT set_config('lock_timeout', ${`${String(timeoutMs)}ms`}, true)`.execute(trx);
  try {
    const row = await trx
      .selectFrom("paper_accounts")
      .select(["id", "user_id", "kind", "status", "initial_cash"])
      .where("id", "=", accountId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    return toLockedAccount(row);
  } catch (error) {
    if (isLockTimeoutError(error)) {
      throw new AccountLockTimeout(accountId);
    }
    throw error;
  }
}

export async function ensureBaseAccount(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly now: Date },
): Promise<LockedAccount> {
  return db.transaction().execute(async (trx) => {
    const inserted = await trx
      .insertInto("paper_accounts")
      .values({
        user_id: input.userId,
        kind: "base",
        purpose: "personal",
        period_no: 1,
        initial_cash: BASE_INITIAL_CASH,
        status: "active",
      })
      .onConflict((oc) =>
        oc
          .columns(["user_id", "kind"])
          .where("status", "=", "active")
          .where("purpose", "=", "personal")
          .doNothing(),
      )
      .returning(["id", "user_id", "kind", "status", "initial_cash"])
      .executeTakeFirst();

    if (inserted !== undefined) {
      await postJournal(trx, {
        accountId: inserted.id,
        kind: "account_open",
        refType: "account",
        refId: inserted.id,
        tradingDate: tradingDateOf(input.now),
        occurredAt: input.now,
        idempotencyKey: `open:${inserted.id}`,
        postings: openingPostings({ accountId: inserted.id, initialCash: BASE_INITIAL_CASH }),
      });
      return toLockedAccount(inserted);
    }

    const existing = await trx
      .selectFrom("paper_accounts")
      .select(["id", "user_id", "kind", "status", "initial_cash"])
      .where("user_id", "=", input.userId)
      .where("kind", "=", "base")
      .where("status", "=", "active")
      .where("purpose", "=", "personal")
      .executeTakeFirstOrThrow();
    return toLockedAccount(existing);
  });
}

export async function findOwnedAccount(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly userId: string },
): Promise<LockedAccount | undefined> {
  const row = await db
    .selectFrom("paper_accounts")
    .select(["id", "user_id", "kind", "status", "initial_cash"])
    .where("id", "=", input.accountId)
    .where("user_id", "=", input.userId)
    .executeTakeFirst();
  return row === undefined ? undefined : toLockedAccount(row);
}

export async function readBalances(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly symbol: string },
): Promise<{ readonly cashAvailable: number; readonly positionAvailable: number }> {
  const [cashRow, positionRow] = await Promise.all([
    trx
      .selectFrom("cash_balances")
      .select("available")
      .where("account_id", "=", input.accountId)
      .executeTakeFirst(),
    trx
      .selectFrom("positions")
      .select("qty_available")
      .where("account_id", "=", input.accountId)
      .where("symbol", "=", input.symbol)
      .executeTakeFirst(),
  ]);
  return {
    cashAvailable: cashRow?.available ?? 0,
    positionAvailable: positionRow?.qty_available ?? 0,
  };
}
