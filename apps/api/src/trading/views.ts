import type {
  AccountSummary,
  Fill,
  Order,
  OrderDetail,
  OrderSide,
  OrderStatus,
  OrderType,
} from "@gemtrade/contracts";
import { type FillRow, type LockedAccount, type OrderRow, resetAvailableAt } from "@gemtrade/trading-store";

export function toAccountSummary(account: LockedAccount): AccountSummary {
  const nextReset = resetAvailableAt(account);
  return {
    id: account.id,
    kind: account.kind as AccountSummary["kind"],
    purpose: account.purpose as AccountSummary["purpose"],
    seasonId: account.seasonId,
    status: account.status,
    periodNo: account.periodNo,
    initialCash: account.initialCash,
    createdAt: account.createdAt.toISOString(),
    closedAt: account.closedAt === null ? null : account.closedAt.toISOString(),
    resetAvailableAt: nextReset === null ? null : nextReset.toISOString(),
  };
}

export function toOrderDto(row: OrderRow): Order {
  return {
    id: row.id,
    accountId: row.account_id,
    clientOrderId: row.client_order_id,
    symbol: row.symbol,
    requestedSymbol: row.requested_symbol ?? row.symbol,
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
