import type { DB } from "@gemtrade/db";
import { assertSafeInt, type FillDraft, type FillOutcome, nextAverageCost } from "@gemtrade/trading-core";
import { insertFill, type OrderRow, postJournal, recordFillOnOrder } from "@gemtrade/trading-store";
import type { Transaction } from "kysely";

async function updateBuyAverageCost(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly quantity: number;
    readonly cost: number;
    readonly fee: number;
  },
): Promise<void> {
  const pos = await trx
    .selectFrom("positions")
    .select(["qty_available", "qty_held", "qty_pending", "avg_cost"])
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .executeTakeFirstOrThrow();

  const previousTotal = pos.qty_available + pos.qty_held + pos.qty_pending - input.quantity;
  const nextAvg = nextAverageCost({
    previousQuantity: Math.max(0, previousTotal),
    previousAverage: pos.avg_cost,
    quantity: input.quantity,
    cost: input.cost,
    fee: input.fee,
  });

  await trx
    .updateTable("positions")
    .set({ avg_cost: nextAvg })
    .where("account_id", "=", input.accountId)
    .where("symbol", "=", input.symbol)
    .execute();
}

export async function persistFill(
  trx: Transaction<DB>,
  input: {
    readonly order: OrderRow;
    readonly draft: FillDraft;
    readonly outcome: FillOutcome;
    readonly now: Date;
  },
): Promise<OrderRow | null> {
  const { order, draft, outcome, now } = input;
  const barTs = new Date(draft.barStartMs);
  const inserted = await insertFill(trx, {
    order_id: order.id,
    bar_ts: barTs,
    qty: draft.quantity,
    price: draft.price,
    fee: outcome.fee,
    tax: outcome.tax,
  });
  if (!inserted) return null;

  await postJournal(trx, {
    accountId: order.account_id,
    kind: "order_fill",
    refType: "order",
    refId: order.id,
    tradingDate: order.trading_date,
    occurredAt: now,
    idempotencyKey: `fill:${order.id}:${String(draft.barStartMs)}`,
    postings: outcome.postings,
  });
  if (order.side === "buy") {
    const cost = assertSafeInt(draft.quantity * draft.price, "fillBuyCost");
    await updateBuyAverageCost(trx, {
      accountId: order.account_id,
      symbol: order.symbol,
      quantity: draft.quantity,
      cost,
      fee: outcome.fee,
    });
  }
  return recordFillOnOrder(trx, {
    order,
    quantity: draft.quantity,
    cashReleased: outcome.cashReleased,
    now,
  });
}
