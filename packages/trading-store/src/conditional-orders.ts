import type { ConditionalCancelReason, ConditionalStatus } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Insertable, Kysely, Selectable, Transaction } from "kysely";

export type ConditionalOrderRow = Selectable<DB["conditional_orders"]>;
export type NewConditionalOrder = Insertable<DB["conditional_orders"]>;

const ACTIVE = "active";
const ENDED_PARENT_STATUSES = ["cancelled", "expired"] as const;

/** A parent order that ended without further fills possible (R3); filled orders are not "ended unfilled". */
export function isEndedOrderStatus(status: string): boolean {
  return (ENDED_PARENT_STATUSES as readonly string[]).includes(status);
}

export async function insertConditionalOrders(
  trx: Transaction<DB>,
  rows: readonly NewConditionalOrder[],
): Promise<ConditionalOrderRow[]> {
  if (rows.length === 0) return [];
  return trx.insertInto("conditional_orders").values([...rows]).returningAll().execute();
}

export async function countActiveConditionalOrders(trx: Transaction<DB>, accountId: string): Promise<number> {
  const row = await trx
    .selectFrom("conditional_orders")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("account_id", "=", accountId)
    .where("status", "=", ACTIVE)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

export async function findConditionalOrdersByRequest(
  trx: Transaction<DB>,
  input: { readonly accountId: string; readonly clientRequestId: string },
): Promise<ConditionalOrderRow[]> {
  return trx
    .selectFrom("conditional_orders")
    .selectAll()
    .where("account_id", "=", input.accountId)
    .where("client_request_id", "=", input.clientRequestId)
    .orderBy("kind")
    .execute();
}

export async function listConditionalOrders(
  db: Kysely<DB>,
  input: { readonly accountId: string; readonly status?: ConditionalStatus },
): Promise<ConditionalOrderRow[]> {
  let query = db.selectFrom("conditional_orders").selectAll().where("account_id", "=", input.accountId);
  if (input.status !== undefined) query = query.where("status", "=", input.status);
  return query.orderBy("created_at", "desc").orderBy("id").execute();
}

/** Candidates for one 1m bar: active, already eligible at the bar start, not past expiry. */
export async function listActiveConditionalsForBar(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly barStart: Date; readonly tradingDate: string },
): Promise<ConditionalOrderRow[]> {
  return db
    .selectFrom("conditional_orders")
    .selectAll()
    .where("symbol", "=", input.symbol)
    .where("status", "=", ACTIVE)
    .where("eligible_from", "<=", input.barStart)
    .where("expires_on", ">=", input.tradingDate)
    .orderBy("created_at")
    .orderBy("id")
    .execute();
}

/** Row lock for the trigger transaction; `undefined` when another pass already consumed it (BR-138). */
export async function claimConditionalForTrigger(
  trx: Transaction<DB>,
  id: string,
): Promise<ConditionalOrderRow | undefined> {
  return trx
    .selectFrom("conditional_orders")
    .selectAll()
    .where("id", "=", id)
    .where("status", "=", ACTIVE)
    .forUpdate()
    .executeTakeFirst();
}

export async function markConditionalTriggered(
  trx: Transaction<DB>,
  input: { readonly id: string; readonly orderId: string; readonly barTs: Date; readonly now: Date },
): Promise<void> {
  await trx
    .updateTable("conditional_orders")
    .set({ status: "triggered", triggered_order_id: input.orderId, triggered_bar_ts: input.barTs, updated_at: input.now })
    .where("id", "=", input.id)
    .where("status", "=", ACTIVE)
    .executeTakeFirstOrThrow();
}

export async function markConditionalRejected(
  trx: Transaction<DB>,
  input: { readonly id: string; readonly code: string; readonly detail: string; readonly barTs: Date; readonly now: Date },
): Promise<void> {
  await trx
    .updateTable("conditional_orders")
    .set({
      status: "rejected",
      reject_code: input.code,
      reject_detail: input.detail,
      triggered_bar_ts: input.barTs,
      updated_at: input.now,
    })
    .where("id", "=", input.id)
    .where("status", "=", ACTIVE)
    .executeTakeFirstOrThrow();
}

export interface CancelConditionalInput {
  readonly ids?: readonly string[];
  readonly ocoGroupId?: string;
  readonly accountId?: string;
  readonly reason: ConditionalCancelReason;
  readonly now: Date;
}

/** Cancels only `active` rows matching every given filter; at least one filter is required. */
export async function cancelConditionalOrders(trx: Transaction<DB>, input: CancelConditionalInput): Promise<number> {
  if (input.ids === undefined && input.ocoGroupId === undefined && input.accountId === undefined) {
    throw new Error("cancelConditionalOrders needs ids, ocoGroupId or accountId; refusing to cancel every row.");
  }
  if (input.ids?.length === 0) return 0;
  let query = trx
    .updateTable("conditional_orders")
    .set({ status: "cancelled", cancel_reason: input.reason, updated_at: input.now })
    .where("status", "=", ACTIVE);
  if (input.ids !== undefined) query = query.where("id", "in", [...input.ids]);
  if (input.ocoGroupId !== undefined) query = query.where("oco_group_id", "=", input.ocoGroupId);
  if (input.accountId !== undefined) query = query.where("account_id", "=", input.accountId);
  const result = await query.executeTakeFirst();
  return Number(result.numUpdatedRows);
}

/** Updates an active leg under the caller's account lock; a raced trigger yields no row. */
export async function updateConditionalPrices(
  trx: Transaction<DB>,
  input: { readonly id: string; readonly accountId: string; readonly triggerPrice: number; readonly limitPrice: number | null; readonly now: Date },
): Promise<ConditionalOrderRow | undefined> {
  return trx.updateTable("conditional_orders")
    .set({ trigger_price: input.triggerPrice, limit_price: input.limitPrice, updated_at: input.now })
    .where("id", "=", input.id).where("account_id", "=", input.accountId).where("status", "=", ACTIVE)
    .returningAll().executeTakeFirst();
}

/** Moves active exits to a replacement parent so the orphan sweep does not cancel them (BR-116). */
export async function reparentConditionalOrders(
  trx: Transaction<DB>,
  input: { readonly fromOrderId: string; readonly toOrderId: string; readonly now: Date },
): Promise<number> {
  const result = await trx.updateTable("conditional_orders")
    .set({ parent_order_id: input.toOrderId, updated_at: input.now })
    .where("parent_order_id", "=", input.fromOrderId).where("status", "=", ACTIVE)
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

/** BR-137: active rows whose last session is before `tradingDate` become `expired`. Idempotent. */
export async function expireConditionalOrders(
  db: Kysely<DB>,
  input: { readonly tradingDate: string; readonly now: Date },
): Promise<number> {
  const result = await db
    .updateTable("conditional_orders")
    .set({ status: "expired", updated_at: input.now })
    .where("status", "=", ACTIVE)
    .where("expires_on", "<", input.tradingDate)
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

/** R3: attached exits whose parent buy ended (cancelled/expired) with nothing filled. Idempotent. */
export async function cancelOrphanedChildren(db: Kysely<DB>, input: { readonly now: Date }): Promise<number> {
  const result = await db
    .updateTable("conditional_orders")
    .set({ status: "cancelled", cancel_reason: "parent_unfilled", updated_at: input.now })
    .where("status", "=", ACTIVE)
    .where("parent_order_id", "in", (eb) =>
      eb
        .selectFrom("orders")
        .select("orders.id")
        .where("orders.status", "in", [...ENDED_PARENT_STATUSES])
        .where("orders.filled_qty", "=", 0),
    )
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}
