import type { OrderSide } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { basePolicy, tradingDateOf } from "@gemtrade/trading-core";
import type { Transaction } from "kysely";

import { postJournal } from "./journal.js";
import type { OrderRow } from "./orders.js";

export async function closeOrder(
  trx: Transaction<DB>,
  input: {
    readonly order: OrderRow;
    readonly status: "cancelled" | "expired";
    readonly now: Date;
  },
): Promise<OrderRow> {
  const { order, status, now } = input;
  if (order.market !== "DERIVATIVES") {
    const postings = basePolicy.releasePostings({
      accountId: order.account_id,
      symbol: order.symbol,
      side: order.side as OrderSide,
      unfilledQuantity: order.qty - order.filled_qty,
      heldCashRemaining: order.held_cash_remaining,
    });

    if (postings.length > 0) {
      await postJournal(trx, {
        accountId: order.account_id,
        kind: "order_release",
        refType: "order",
        refId: order.id,
        tradingDate: tradingDateOf(now),
        occurredAt: now,
        idempotencyKey: `release:${order.id}`,
        postings,
      });
    }
  }

  return trx
    .updateTable("orders")
    .set({
      status,
      held_cash_remaining: 0,
      updated_at: now,
    })
    .where("id", "=", order.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}
