import { INTERNATIONAL_MARKETS, isInternationalMarket, splitMarketSymbol } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type FillDraft, type FillOutcome, nextAverageCost, notionalMinorUnits } from "@gemtrade/trading-core";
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

/**
 * What the fill debited for the shares, in the wallet's minor unit: LSE prices are hundredths of a
 * penny and TSE tenths of a yen, so they go through the market's divisor rounding up, as the buy
 * posting does (D3). VN and US prices are already the minor unit.
 */
function buyCostMinorUnits(symbol: string, draft: FillDraft): number {
  const { market } = splitMarketSymbol(symbol);
  const divisor = isInternationalMarket(market) ? INTERNATIONAL_MARKETS[market].priceDivisor : 1;
  return notionalMinorUnits({ quantity: draft.quantity, price: draft.price, divisor, rounding: "up" });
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
    await updateBuyAverageCost(trx, {
      accountId: order.account_id,
      symbol: order.symbol,
      quantity: draft.quantity,
      cost: buyCostMinorUnits(order.symbol, draft),
      // A buy pays tax only abroad (UK stamp duty, French FTT); it is part of what the shares cost.
      fee: outcome.fee + outcome.tax,
    });
  }
  return recordFillOnOrder(trx, {
    order,
    quantity: draft.quantity,
    cashReleased: outcome.cashReleased,
    now,
  });
}
