import type { Order, OrderStatus } from "@gemtrade/contracts";

export const ORDER_BOOK_TABS = ["open", "filled", "cancelled", "expired"] as const;
export type OrderBookTab = (typeof ORDER_BOOK_TABS)[number];

export const ORDER_BOOK_TAB_LABELS: Readonly<Record<OrderBookTab, string>> = {
  open: "Chờ khớp",
  filled: "Đã khớp",
  cancelled: "Đã hủy",
  expired: "Hết hiệu lực",
};

export const ORDER_STATUS_LABELS: Readonly<Record<OrderStatus, string>> = {
  open: "Chờ khớp",
  partially_filled: "Khớp một phần",
  filled: "Đã khớp",
  cancelled: "Đã hủy",
  expired: "Hết hiệu lực",
};

export function orderSymbolLabel(order: Order): string {
  return order.requestedSymbol !== order.symbol
    ? `${order.requestedSymbol} → ${order.symbol}`
    : order.symbol;
}

function tabForStatus(status: OrderStatus): OrderBookTab {
  if (status === "open" || status === "partially_filled") return "open";
  return status;
}

export function groupOrdersByTab(
  orders: readonly Order[],
): Readonly<Record<OrderBookTab, readonly Order[]>> {
  const buckets: Record<OrderBookTab, Order[]> = {
    open: [],
    filled: [],
    cancelled: [],
    expired: [],
  };
  const sorted = [...orders].toSorted((a, b) => b.placedAt.localeCompare(a.placedAt));
  for (const order of sorted) {
    buckets[tabForStatus(order.status)].push(order);
  }
  return buckets;
}
