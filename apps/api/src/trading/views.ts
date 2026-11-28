import type {
  AccountDetail,
  AccountSummary,
  Fill,
  Order,
  OrderDetail,
  OrderSide,
  OrderStatus,
  OrderType,
  Position,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FillRow, LockedAccount, OrderRow } from "@gemtrade/trading-store";
import type { Selectable } from "kysely";

export function toAccountSummary(account: LockedAccount): AccountSummary {
  return {
    id: account.id,
    kind: account.kind as AccountSummary["kind"],
    status: account.status,
  };
}

export function toOrderDto(row: OrderRow): Order {
  return {
    id: row.id,
    accountId: row.account_id,
    clientOrderId: row.client_order_id,
    symbol: row.symbol,
    side: row.side as OrderSide,
    type: row.type as OrderType,
    quantity: row.qty,
    limitPrice: row.limit_price,
    filledQuantity: row.filled_qty,
    status: row.status as OrderStatus,
    placedAt: row.placed_at.toISOString(),
    eligibleFrom: row.eligible_from.toISOString(),
    tradingDate: row.trading_date,
  };
}

export function toFillDto(row: FillRow): Fill {
  return {
    barTs: row.bar_ts.toISOString(),
    quantity: row.qty,
    price: row.price,
    fee: row.fee,
    tax: row.tax,
  };
}

export function toOrderDetail(order: OrderRow, fills: readonly FillRow[]): OrderDetail {
  return {
    ...toOrderDto(order),
    fills: fills.map(toFillDto),
  };
}

export function toAccountDetail(input: {
  readonly account: LockedAccount;
  readonly cash: { readonly available: number; readonly held: number } | undefined;
  readonly positions: readonly Selectable<DB["positions"]>[];
}): AccountDetail {
  const positions: Position[] = input.positions.map((pos) => ({
    symbol: pos.symbol,
    available: pos.qty_available,
    held: pos.qty_held,
    pending: pos.qty_pending,
    avgCost: pos.avg_cost,
  }));

  return {
    id: input.account.id,
    kind: input.account.kind as AccountDetail["kind"],
    status: input.account.status,
    initialCash: input.account.initialCash,
    cash: {
      available: input.cash?.available ?? 0,
      held: input.cash?.held ?? 0,
    },
    positions,
  };
}
