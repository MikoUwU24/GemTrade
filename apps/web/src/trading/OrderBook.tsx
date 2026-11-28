import type { Order } from "@gemtrade/contracts";
import { useCallback, useMemo } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { formatNumber } from "../lib/format-number";
import {
  groupOrdersByTab,
  ORDER_BOOK_TAB_LABELS,
  ORDER_BOOK_TABS,
  ORDER_STATUS_LABELS,
  orderSymbolLabel,
  type OrderBookTab,
} from "./order-book";
import { useCancelOrder } from "./use-trading";

export interface OrderBookProperties {
  readonly accountId: string;
  readonly orders: readonly Order[];
  readonly canCancel: boolean;
}

const TIME_START_INDEX = 11;
const TIME_END_INDEX = 19;

function formatPlacedTime(placedAt: string): string {
  return placedAt.slice(TIME_START_INDEX, TIME_END_INDEX);
}

function OrderRow({
  order,
  showCancel,
  onCancel,
  isCancelling,
}: {
  readonly order: Order;
  readonly showCancel: boolean;
  readonly onCancel: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly isCancelling: boolean;
}) {
  return (
    <tr className="border-t">
      <td className="py-1.5 pr-2 font-mono text-xs">{formatPlacedTime(order.placedAt)}</td>
      <td className="py-1.5 pr-2 font-medium">{orderSymbolLabel(order)}</td>
      <td className={`py-1.5 pr-2 ${order.side === "buy" ? "text-emerald-600" : "text-rose-600"}`}>
        {order.side === "buy" ? "Mua" : "Bán"}
      </td>
      <td className="py-1.5 pr-2">{order.type}</td>
      <td className="py-1.5 pr-2 text-right">{formatNumber(order.quantity)}</td>
      <td className="py-1.5 pr-2 text-right">
        {order.limitPrice === null ? "MKT" : formatNumber(order.limitPrice)}
      </td>
      <td className="py-1.5 pr-2 text-right">{formatNumber(order.filledQuantity)}</td>
      <td className="py-1.5 pr-2">{ORDER_STATUS_LABELS[order.status]}</td>
      {showCancel && (
        <td className="py-1.5 text-right">
          <button
            type="button"
            data-order-id={order.id}
            disabled={isCancelling}
            onClick={onCancel}
            className="rounded border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-50"
          >
            Hủy
          </button>
        </td>
      )}
    </tr>
  );
}

function OrderTabTable({
  orders,
  showCancel,
  onCancel,
  isCancelling,
}: {
  readonly orders: readonly Order[];
  readonly showCancel: boolean;
  readonly onCancel: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly isCancelling: boolean;
}) {
  if (orders.length === 0) {
    return <p className="py-6 text-center text-xs text-muted-foreground">Không có lệnh.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1.5 pr-2">Giờ đặt</th>
            <th className="py-1.5 pr-2">Mã</th>
            <th className="py-1.5 pr-2">Mua/Bán</th>
            <th className="py-1.5 pr-2">Loại</th>
            <th className="py-1.5 pr-2 text-right">KL</th>
            <th className="py-1.5 pr-2 text-right">Giá</th>
            <th className="py-1.5 pr-2 text-right">Đã khớp</th>
            <th className="py-1.5 pr-2">Trạng thái</th>
            {showCancel && <th className="py-1.5 text-right" />}
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <OrderRow
              key={order.id}
              order={order}
              showCancel={showCancel}
              onCancel={onCancel}
              isCancelling={isCancelling}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OrderBook({ accountId, orders, canCancel }: OrderBookProperties) {
  const cancelOrder = useCancelOrder(accountId);
  const grouped = useMemo(() => groupOrdersByTab(orders), [orders]);
  const handleCancel = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const orderId = event.currentTarget.dataset["orderId"];
      if (orderId) cancelOrder.mutate(orderId);
    },
    [cancelOrder],
  );

  return (
    <section className="rounded-lg border p-4">
      <h2 className="mb-3 text-sm font-semibold">Sổ lệnh</h2>
      <Tabs defaultValue="open">
        <TabsList>
          {ORDER_BOOK_TABS.map((tab: OrderBookTab) => (
            <TabsTrigger key={tab} value={tab}>
              {ORDER_BOOK_TAB_LABELS[tab]} ({grouped[tab].length})
            </TabsTrigger>
          ))}
        </TabsList>
        {ORDER_BOOK_TABS.map((tab: OrderBookTab) => (
          <TabsContent key={tab} value={tab}>
            <OrderTabTable
              orders={grouped[tab]}
              showCancel={tab === "open" && canCancel}
              onCancel={handleCancel}
              isCancelling={cancelOrder.isPending}
            />
          </TabsContent>
        ))}
      </Tabs>
    </section>
  );
}
