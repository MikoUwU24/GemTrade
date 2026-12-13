import {
  type FxOrder,
  type FxOrderStatus,
  MARKET_TIME_ZONE,
  type WalletCurrency,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  assertSafeInt,
  BPS_DENOMINATOR,
  FX_RATE_SCALE,
  type PostingDraft,
  type RationalRate,
  SYSTEM_ACCOUNT_ID,
  tradingDateOf,
} from "@gemtrade/trading-core";
import type { Kysely, Transaction } from "kysely";

import { postJournal } from "./journal.js";

const FX_RATE_DECIMALS = 8;
const ZERO_BIGINT = 0n;
const BPS_DENOMINATOR_BIGINT = BigInt(BPS_DENOMINATOR);

const FX_ORDER_COLUMNS = [
  "id",
  "account_id",
  "client_order_id",
  "from_currency",
  "to_currency",
  "amount_from",
  "status",
  "placed_at",
  "filled_at",
  "rate",
  "amount_to",
] as const;

export interface FxOrderRow {
  readonly id: string;
  readonly account_id: string;
  readonly client_order_id: string;
  readonly from_currency: string;
  readonly to_currency: string;
  readonly amount_from: number;
  readonly status: string;
  readonly placed_at: Date;
  readonly filled_at: Date | null;
  readonly rate: string | null;
  readonly amount_to: number | null;
}

export function fxHoldIdempotencyKey(orderId: string): string {
  return `fx_hold:${orderId}`;
}

export function fxFillIdempotencyKey(orderId: string): string {
  return `fx_fill:${orderId}`;
}

export function fxReleaseIdempotencyKey(orderId: string): string {
  return `fx_release:${orderId}`;
}

export function toFxOrderDto(row: FxOrderRow): FxOrder {
  return {
    id: row.id,
    accountId: row.account_id,
    clientOrderId: row.client_order_id,
    from: row.from_currency as WalletCurrency,
    to: row.to_currency as WalletCurrency,
    amount: row.amount_from,
    amountTo: row.amount_to,
    rate: row.rate,
    status: row.status as FxOrderStatus,
    placedAt: row.placed_at.toISOString(),
    filledAt: row.filled_at === null ? null : row.filled_at.toISOString(),
  };
}

/** Formats the spread-adjusted effective FX execution rate to 8 decimals using bigint arithmetic only. */
export function formatFxRate(rate: RationalRate, spreadBps: number): string {
  assertSafeInt(spreadBps, "spreadBps");
  if (spreadBps < 0 || spreadBps >= BPS_DENOMINATOR) {
    throw new RangeError(`spreadBps must be in [0, ${String(BPS_DENOMINATOR)}) (got ${String(spreadBps)})`);
  }
  if (rate.num <= ZERO_BIGINT || rate.den <= ZERO_BIGINT) {
    throw new RangeError(`FX rate must be positive (got ${String(rate.num)}/${String(rate.den)})`);
  }
  const scaled =
    (rate.num * BigInt(BPS_DENOMINATOR - spreadBps) * FX_RATE_SCALE) /
    (rate.den * BPS_DENOMINATOR_BIGINT);
  if (scaled <= ZERO_BIGINT) {
    throw new RangeError("Effective FX rate underflowed 8 decimal places");
  }
  const whole = scaled / FX_RATE_SCALE;
  const fraction = (scaled % FX_RATE_SCALE).toString().padStart(FX_RATE_DECIMALS, "0");
  return `${whole.toString()}.${fraction}`;
}

export function fxHoldPostings(input: {
  readonly accountId: string;
  readonly currency: WalletCurrency;
  readonly amount: number;
}): readonly PostingDraft[] {
  return [
    { accountId: input.accountId, bucket: "cash.available", unit: input.currency, amount: -input.amount, availableOn: null },
    { accountId: input.accountId, bucket: "cash.held", unit: input.currency, amount: input.amount, availableOn: null },
  ];
}

export function fxReleasePostings(input: {
  readonly accountId: string;
  readonly currency: WalletCurrency;
  readonly amount: number;
}): readonly PostingDraft[] {
  return [
    { accountId: input.accountId, bucket: "cash.held", unit: input.currency, amount: -input.amount, availableOn: null },
    { accountId: input.accountId, bucket: "cash.available", unit: input.currency, amount: input.amount, availableOn: null },
  ];
}

export function fxFillPostings(input: {
  readonly accountId: string;
  readonly fromCurrency: WalletCurrency;
  readonly toCurrency: WalletCurrency;
  readonly amountFrom: number;
  readonly amountTo: number;
}): readonly PostingDraft[] {
  return [
    { accountId: input.accountId, bucket: "cash.held", unit: input.fromCurrency, amount: -input.amountFrom, availableOn: null },
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: input.fromCurrency, amount: input.amountFrom, availableOn: null },
    { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: input.toCurrency, amount: -input.amountTo, availableOn: null },
    { accountId: input.accountId, bucket: "cash.available", unit: input.toCurrency, amount: input.amountTo, availableOn: null },
  ];
}

export async function findActiveInternationalAccount(
  db: Kysely<DB>,
  userId: string,
): Promise<{ readonly id: string } | undefined> {
  return db
    .selectFrom("paper_accounts")
    .select("id")
    .where("user_id", "=", userId)
    .where("kind", "=", "international")
    .where("purpose", "=", "personal")
    .where("status", "=", "active")
    .executeTakeFirst();
}

export async function listAccountFxOrders(
  db: Kysely<DB>,
  accountId: string,
): Promise<readonly FxOrderRow[]> {
  return db
    .selectFrom("fx_orders")
    .select(FX_ORDER_COLUMNS)
    .where("account_id", "=", accountId)
    .orderBy("placed_at", "desc")
    .orderBy("id", "desc")
    .execute();
}

export async function findFxOrderByClientId(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly clientOrderId: string },
): Promise<FxOrderRow | undefined> {
  return trx
    .selectFrom("fx_orders")
    .select(FX_ORDER_COLUMNS)
    .where("account_id", "=", input.accountId)
    .where("client_order_id", "=", input.clientOrderId)
    .executeTakeFirst();
}

export async function findOwnedFxOrderAccount(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly orderId: string },
): Promise<{ readonly id: string; readonly accountId: string } | undefined> {
  const row = await db
    .selectFrom("fx_orders")
    .innerJoin("paper_accounts", "paper_accounts.id", "fx_orders.account_id")
    .select(["fx_orders.id", "fx_orders.account_id"])
    .where("fx_orders.id", "=", input.orderId)
    .where("paper_accounts.user_id", "=", input.userId)
    .executeTakeFirst();
  return row === undefined ? undefined : { id: row.id, accountId: row.account_id };
}

export async function lockAccountFxOrder(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly orderId: string },
): Promise<FxOrderRow | undefined> {
  return trx
    .selectFrom("fx_orders")
    .select(FX_ORDER_COLUMNS)
    .where("id", "=", input.orderId)
    .where("account_id", "=", input.accountId)
    .forUpdate()
    .executeTakeFirst();
}

export async function readWalletAvailable(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly currency: WalletCurrency },
): Promise<number> {
  const row = await trx
    .selectFrom("wallet_balances")
    .select("available")
    .where("account_id", "=", input.accountId)
    .where("currency", "=", input.currency)
    .executeTakeFirst();
  return row?.available ?? 0;
}

export async function insertFxOrder(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly clientOrderId: string;
    readonly from: WalletCurrency;
    readonly to: WalletCurrency;
    readonly amount: number;
    readonly placedAt: Date;
  },
): Promise<FxOrderRow> {
  return trx
    .insertInto("fx_orders")
    .values({
      account_id: input.accountId,
      client_order_id: input.clientOrderId,
      from_currency: input.from,
      to_currency: input.to,
      amount_from: input.amount,
      status: "pending",
      placed_at: input.placedAt,
    })
    .returning(FX_ORDER_COLUMNS)
    .executeTakeFirstOrThrow();
}

export async function releaseFxOrderInTx(
  trx: Transaction<DB>,
  input: {
    readonly order: FxOrderRow;
    readonly status: "cancelled" | "expired";
    readonly now: Date;
  },
): Promise<FxOrderRow> {
  const updated = await trx
    .updateTable("fx_orders")
    .set({ status: input.status })
    .where("id", "=", input.order.id)
    .returning(FX_ORDER_COLUMNS)
    .executeTakeFirstOrThrow();

  await postJournal(trx, {
    accountId: input.order.account_id,
    kind: "fx_release",
    refType: "fx_order",
    refId: input.order.id,
    tradingDate: tradingDateOf(input.now, MARKET_TIME_ZONE.us),
    occurredAt: input.now,
    idempotencyKey: fxReleaseIdempotencyKey(input.order.id),
    postings: fxReleasePostings({
      accountId: input.order.account_id,
      currency: input.order.from_currency as WalletCurrency,
      amount: input.order.amount_from,
    }),
  });
  return updated;
}

export async function fillFxOrderInTx(
  trx: Transaction<DB>,
  input: {
    readonly order: FxOrderRow;
    readonly rate: string;
    readonly amountTo: number;
    readonly filledAt: Date;
  },
): Promise<FxOrderRow> {
  const updated = await trx
    .updateTable("fx_orders")
    .set({
      status: "filled",
      filled_at: input.filledAt,
      rate: input.rate,
      amount_to: input.amountTo,
    })
    .where("id", "=", input.order.id)
    .returning(FX_ORDER_COLUMNS)
    .executeTakeFirstOrThrow();

  await postJournal(trx, {
    accountId: input.order.account_id,
    kind: "fx_fill",
    refType: "fx_order",
    refId: input.order.id,
    tradingDate: tradingDateOf(input.filledAt, MARKET_TIME_ZONE.us),
    occurredAt: input.filledAt,
    idempotencyKey: fxFillIdempotencyKey(input.order.id),
    postings: fxFillPostings({
      accountId: input.order.account_id,
      fromCurrency: input.order.from_currency as WalletCurrency,
      toCurrency: input.order.to_currency as WalletCurrency,
      amountFrom: input.order.amount_from,
      amountTo: input.amountTo,
    }),
  });
  return updated;
}
