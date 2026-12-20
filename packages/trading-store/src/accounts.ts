import {
  type AccountKind,
  BASE_INITIAL_CASH,
  type Currency,
  DERIVATIVES_INITIAL_CASH,
  INITIAL_CASH_BY_KIND,
  type Market,
  MARKET_CURRENCY,
  MARKET_TIME_ZONE,
  type WalletCurrency,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  basePolicy,
  derivativesPolicy,
  openingPostings,
  tradingDateOf,
} from "@gemtrade/trading-core";
import { type Kysely, sql, type Transaction } from "kysely";

import { cancelConditionalOrders } from "./conditional-orders.js";
import { postJournal } from "./journal.js";
import { closeOrder } from "./lifecycle.js";
import { lockAccountOrder } from "./orders.js";
import { loadRuleSet } from "./rules.js";

const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const LOCK_NOT_AVAILABLE_SQLSTATE = "55P03";
const OPEN_ORDER_STATUSES = ["open", "partially_filled"] as const;
const ACCOUNT_COLUMNS = [
  "id",
  "user_id",
  "kind",
  "purpose",
  "season_id",
  "period_no",
  "status",
  "initial_cash",
  "created_at",
  "closed_at",
] as const;

export const RESET_COOLDOWN_MS = 604_800_000;

export interface LockedAccount {
  readonly id: string;
  readonly userId: string | null;
  readonly kind: "system" | AccountKind;
  readonly purpose: "system" | "personal" | "competition";
  readonly seasonId: string | null;
  readonly periodNo: number;
  readonly status: "active" | "frozen" | "closed";
  readonly initialCash: number;
  readonly createdAt: Date;
  readonly closedAt: Date | null;
}

export class AccountLockTimeout extends Error {
  constructor(accountId: string) {
    super(`Timed out waiting for lock on account ${accountId}`);
    this.name = "AccountLockTimeout";
  }
}

export class AccountResetTooSoon extends Error {
  readonly nextResetAt: Date;
  constructor(nextResetAt: Date) {
    super(`Account reset is on cooldown until ${nextResetAt.toISOString()}`);
    this.name = "AccountResetTooSoon";
    this.nextResetAt = nextResetAt;
  }
}

export class AccountNotResettable extends Error {
  constructor(accountId: string) {
    super(`Account ${accountId} is not an active personal account`);
    this.name = "AccountNotResettable";
  }
}

export class AccountInternationalExists extends Error {
  constructor(userId: string) {
    super(`User ${userId} already has an active international account`);
    this.name = "AccountInternationalExists";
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
  purpose: string;
  season_id: string | null;
  period_no: number;
  status: string;
  initial_cash: number;
  created_at: Date;
  closed_at: Date | null;
}): LockedAccount {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind as LockedAccount["kind"],
    purpose: row.purpose as LockedAccount["purpose"],
    seasonId: row.season_id,
    periodNo: row.period_no,
    status: row.status as LockedAccount["status"],
    initialCash: row.initial_cash,
    createdAt: row.created_at,
    closedAt: row.closed_at,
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
      .select(ACCOUNT_COLUMNS)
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

function openingPostingsFor(input: {
  readonly accountId: string;
  readonly kind: AccountKind;
  readonly market: Market;
  readonly initialCash: number;
}) {
  const { accountId, initialCash } = input;
  if (input.kind === "derivatives") {
    return derivativesPolicy.openingPostings({ accountId, initialCash });
  }
  return openingPostings({ accountId, initialCash, cashUnit: MARKET_CURRENCY[input.market] });
}

async function postAccountOpeningJournal(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly kind: AccountKind;
    /** Decides the wallet that receives the opening cash and the time zone of its trading date. */
    readonly market: Market;
    readonly initialCash: number;
    readonly now: Date;
  },
): Promise<void> {
  await postJournal(trx, {
    accountId: input.accountId,
    kind: "account_open",
    refType: "account",
    refId: input.accountId,
    tradingDate: tradingDateOf(input.now, MARKET_TIME_ZONE[input.market]),
    occurredAt: input.now,
    idempotencyKey: `open:${input.accountId}`,
    postings: openingPostingsFor(input),
  });
}

async function ensurePersonalAccountKind(
  trx: Transaction<DB>,
  input: { readonly userId: string; readonly kind: "base" | "derivatives"; readonly now: Date },
): Promise<LockedAccount> {
  const initialCash = input.kind === "base" ? BASE_INITIAL_CASH : DERIVATIVES_INITIAL_CASH;
  const inserted = await trx
    .insertInto("paper_accounts")
    .values({
      user_id: input.userId,
      kind: input.kind,
      purpose: "personal",
      period_no: 1,
      initial_cash: initialCash,
      status: "active",
    })
    .onConflict((oc) =>
      oc
        .columns(["user_id", "kind"])
        .where("status", "=", "active")
        .where("purpose", "=", "personal")
        .doNothing(),
    )
    .returning(ACCOUNT_COLUMNS)
    .executeTakeFirst();

  if (inserted !== undefined) {
    await postAccountOpeningJournal(trx, {
      accountId: inserted.id,
      kind: input.kind,
      market: "vn",
      initialCash,
      now: input.now,
    });
    return toLockedAccount(inserted);
  }

  const existing = await trx
    .selectFrom("paper_accounts")
    .select(ACCOUNT_COLUMNS)
    .where("user_id", "=", input.userId)
    .where("kind", "=", input.kind)
    .where("status", "=", "active")
    .where("purpose", "=", "personal")
    .executeTakeFirstOrThrow();
  return toLockedAccount(existing);
}

/** Creates a competition account inside the caller's transaction using the exact same opening-cash ledger path as personal accounts. */
export async function createCompetitionAccount(
  trx: Transaction<DB>,
  input: {
    readonly userId: string;
    readonly seasonId: string;
    readonly kind: AccountKind;
    /** Market of the season (BR-199): the account holds only that market's currency. */
    readonly market: Market;
    readonly initialCash: number;
    readonly now: Date;
  },
): Promise<LockedAccount> {
  const inserted = await trx
    .insertInto("paper_accounts")
    .values({
      user_id: input.userId,
      kind: input.kind,
      purpose: "competition",
      season_id: input.seasonId,
      period_no: 1,
      initial_cash: input.initialCash,
      status: "active",
      created_at: input.now,
    })
    .returning(ACCOUNT_COLUMNS)
    .executeTakeFirstOrThrow();

  await postAccountOpeningJournal(trx, {
    accountId: inserted.id,
    kind: input.kind,
    market: input.market,
    initialCash: input.initialCash,
    now: input.now,
  });

  return toLockedAccount(inserted);
}

export async function ensurePersonalAccounts(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly now: Date },
): Promise<{ readonly base: LockedAccount; readonly derivatives: LockedAccount }> {
  return db.transaction().execute(async (trx) => {
    const base = await ensurePersonalAccountKind(trx, {
      userId: input.userId,
      kind: "base",
      now: input.now,
    });
    const derivatives = await ensurePersonalAccountKind(trx, {
      userId: input.userId,
      kind: "derivatives",
      now: input.now,
    });
    return { base, derivatives };
  });
}

export async function ensureBaseAccount(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly now: Date },
): Promise<LockedAccount> {
  return db.transaction().execute((trx) =>
    ensurePersonalAccountKind(trx, { userId: input.userId, kind: "base", now: input.now }),
  );
}

/** Opens the user's opt-in personal international account (BR-188/BR-191); throws AccountInternationalExists if already open. */
export async function openInternationalAccount(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly initialCash: number; readonly now: Date },
): Promise<LockedAccount> {
  return db.transaction().execute(async (trx) => {
    const inserted = await trx
      .insertInto("paper_accounts")
      .values({
        user_id: input.userId,
        kind: "international",
        purpose: "personal",
        period_no: 1,
        initial_cash: input.initialCash,
        status: "active",
        created_at: input.now,
      })
      .onConflict((oc) =>
        oc
          .columns(["user_id", "kind"])
          .where("status", "=", "active")
          .where("purpose", "=", "personal")
          .doNothing(),
      )
      .returning(ACCOUNT_COLUMNS)
      .executeTakeFirst();

    if (inserted === undefined) {
      throw new AccountInternationalExists(input.userId);
    }

    await postAccountOpeningJournal(trx, {
      accountId: inserted.id,
      kind: "international",
      market: "us",
      initialCash: input.initialCash,
      now: input.now,
    });
    return toLockedAccount(inserted);
  });
}

export async function listUserAccounts(
  db: Kysely<DB>,
  userId: string,
): Promise<readonly LockedAccount[]> {
  const rows = await db
    .selectFrom("paper_accounts")
    .select(ACCOUNT_COLUMNS)
    .where("user_id", "=", userId)
    .orderBy("kind", "asc")
    .orderBy("period_no", "desc")
    .execute();
  return rows.map((row) => toLockedAccount(row));
}

export function resetAvailableAt(
  account: Pick<LockedAccount, "status" | "purpose" | "periodNo" | "createdAt">,
): Date | null {
  if (account.status !== "active" || account.purpose !== "personal") {
    return null;
  }
  if (account.periodNo === 1) {
    return account.createdAt;
  }
  return new Date(account.createdAt.getTime() + RESET_COOLDOWN_MS);
}

async function cancelAccountOpenOrders(
  trx: Transaction<DB>,
  accountId: string,
  now: Date,
): Promise<string[]> {
  const openOrders = await trx
    .selectFrom("orders")
    .select("id")
    .where("account_id", "=", accountId)
    .where("status", "in", [...OPEN_ORDER_STATUSES])
    .execute();

  const cancelledOrderIds: string[] = [];
  for (const openRow of openOrders) {
    const lockedOrder = await lockAccountOrder(trx, { accountId, orderId: openRow.id });
    if (
      lockedOrder !== undefined &&
      (lockedOrder.status === "open" || lockedOrder.status === "partially_filled")
    ) {
      await closeOrder(trx, { order: lockedOrder, status: "cancelled", now });
      cancelledOrderIds.push(lockedOrder.id);
    }
  }
  return cancelledOrderIds;
}

async function cancelAccountPendingFxOrders(
  trx: Transaction<DB>,
  accountId: string,
  now: Date,
): Promise<void> {
  const pending = await trx
    .selectFrom("fx_orders")
    .select(["id", "from_currency", "amount_from"])
    .where("account_id", "=", accountId)
    .where("status", "=", "pending")
    .forUpdate()
    .execute();

  const tradingDate = tradingDateOf(now, MARKET_TIME_ZONE.us);
  for (const fxOrder of pending) {
    await trx
      .updateTable("fx_orders")
      .set({ status: "cancelled" })
      .where("id", "=", fxOrder.id)
      .execute();
    const unit = fxOrder.from_currency as WalletCurrency;
    await postJournal(trx, {
      accountId,
      kind: "fx_release",
      refType: "fx_order",
      refId: fxOrder.id,
      tradingDate,
      occurredAt: now,
      idempotencyKey: `fx_release:${fxOrder.id}`,
      postings: [
        { accountId, bucket: "cash.held", unit, amount: -fxOrder.amount_from, availableOn: null },
        { accountId, bucket: "cash.available", unit, amount: fxOrder.amount_from, availableOn: null },
      ],
    });
  }
}

async function resolveResetInitialCash(
  trx: Transaction<DB>,
  kind: AccountKind,
  now: Date,
): Promise<number> {
  if (kind !== "international") {
    return INITIAL_CASH_BY_KIND[kind];
  }
  const rules = await loadRuleSet(trx, tradingDateOf(now, MARKET_TIME_ZONE.us));
  return rules.us.initialCashUsdCents;
}

export async function resetAccount(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly now: Date; readonly wallNow: Date },
): Promise<{ readonly account: LockedAccount; readonly cancelledOrderIds: readonly string[] }> {
  return db.transaction().execute(async (trx) => {
    const current = await lockAccount(trx, input.accountId);
    const availableAt = resetAvailableAt(current);
    if (availableAt === null || current.kind === "system" || current.userId === null) {
      throw new AccountNotResettable(input.accountId);
    }
    // Period 1 has no cooldown; its created_at is DB now(), a different clock from wallNow.
    if (current.periodNo > 1 && availableAt.getTime() > input.wallNow.getTime()) {
      throw new AccountResetTooSoon(availableAt);
    }

    const cancelledOrderIds = await cancelAccountOpenOrders(trx, current.id, input.now);
    await cancelConditionalOrders(trx, { accountId: current.id, reason: "account_reset", now: input.now });
    if (current.kind === "international") {
      await cancelAccountPendingFxOrders(trx, current.id, input.now);
    }
    await trx
      .updateTable("paper_accounts")
      .set({ status: "closed", closed_at: input.wallNow })
      .where("id", "=", current.id)
      .execute();

    const initialCash = await resolveResetInitialCash(trx, current.kind, input.now);
    const nextPeriod = await trx
      .insertInto("paper_accounts")
      .values({
        user_id: current.userId,
        kind: current.kind,
        purpose: current.purpose,
        period_no: current.periodNo + 1,
        initial_cash: initialCash,
        status: "active",
        // Same clock as the cooldown check above; DB now() would skew resetAvailableAt.
        created_at: input.wallNow,
      })
      .returning(ACCOUNT_COLUMNS)
      .executeTakeFirstOrThrow();

    await postAccountOpeningJournal(trx, {
      accountId: nextPeriod.id,
      kind: current.kind,
      market: current.kind === "international" ? "us" : "vn",
      initialCash,
      now: input.now,
    });

    return { account: toLockedAccount(nextPeriod), cancelledOrderIds };
  });
}

export async function findOwnedAccount(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly userId: string },
): Promise<LockedAccount | undefined> {
  const row = await db
    .selectFrom("paper_accounts")
    .select(ACCOUNT_COLUMNS)
    .where("id", "=", input.accountId)
    .where("user_id", "=", input.userId)
    .executeTakeFirst();
  return row === undefined ? undefined : toLockedAccount(row);
}

export async function readBalances(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly symbol: string; readonly cashUnit?: Currency },
): Promise<{ readonly cashAvailable: number; readonly positionAvailable: number }> {
  const cashUnit = input.cashUnit ?? basePolicy.cashUnit;
  const [cashRow, positionRow] = await Promise.all([
    cashUnit === basePolicy.cashUnit
      ? trx.selectFrom("cash_balances").select("available").where("account_id", "=", input.accountId).executeTakeFirst()
      : trx.selectFrom("wallet_balances").select("available")
        .where("account_id", "=", input.accountId).where("currency", "=", cashUnit).executeTakeFirst(),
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
