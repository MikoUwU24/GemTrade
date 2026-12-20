import { MARKET_TIME_ZONE, marketOfExchange, type OrderSide } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { basePolicy, internationalPolicy, intlMarketPolicyFor, tradingDateOf } from "@gemtrade/trading-core";
import type { Transaction } from "kysely";

import { postJournal } from "./journal.js";
import type { OrderRow } from "./orders.js";

/** `orders.market` holds the exchange; the release goes back to the wallet the symbol trades in. */
function releaseContextOf(order: Pick<OrderRow, "market" | "symbol">) {
  const market = marketOfExchange(order.market);
  if (market === null) return { policy: basePolicy, timeZone: MARKET_TIME_ZONE.vn };
  const policy = market === "us" ? internationalPolicy : intlMarketPolicyFor({ market, symbol: order.symbol });
  return { policy, timeZone: MARKET_TIME_ZONE[market] };
}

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
    const { policy, timeZone } = releaseContextOf(order);
    const postings = policy.releasePostings({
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
        tradingDate: tradingDateOf(now, timeZone),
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
