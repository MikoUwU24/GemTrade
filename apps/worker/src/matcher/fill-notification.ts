import type { DB } from "@gemtrade/db";
import { insertNotification } from "@gemtrade/notification-store";
import type { OrderRow } from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

async function computeOrderAvgPrice(
  trx: Transaction<DB>,
  input: { readonly orderId: string; readonly fallbackPrice: number },
): Promise<number> {
  const rows = await trx
    .selectFrom("fills")
    .select(["qty", "price"])
    .where("order_id", "=", input.orderId)
    .execute();

  let totalQty = 0;
  let totalNotional = 0;
  for (const row of rows) {
    totalQty += row.qty;
    totalNotional += row.qty * row.price;
  }
  if (totalQty === 0) return input.fallbackPrice;
  return Math.round(totalNotional / totalQty);
}

/** Inserts an `order_filled` notification inside the fill transaction; returns its id or null on dedupe/system account. */
export async function recordOrderFilledNotification(
  trx: Transaction<DB>,
  input: {
    readonly userId: string | null;
    readonly order: OrderRow;
    readonly barTs: Date;
    readonly fillPrice: number;
    readonly now: Date;
  },
): Promise<string | null> {
  if (input.userId === null) return null;
  const { status } = input.order;
  if (status !== "filled" && status !== "partially_filled") return null;

  const avgPrice = await computeOrderAvgPrice(trx, {
    orderId: input.order.id,
    fallbackPrice: input.fillPrice,
  });
  const inserted = await insertNotification(trx, {
    userId: input.userId,
    type: "order_filled",
    payload: {
      orderId: input.order.id,
      symbol: input.order.symbol,
      side: input.order.side,
      filledQty: input.order.filled_qty,
      avgPrice,
      status,
    },
    dedupeKey: `fill:${input.order.id}:${input.barTs.toISOString()}`,
    createdAt: input.now,
  });
  return inserted?.id ?? null;
}
