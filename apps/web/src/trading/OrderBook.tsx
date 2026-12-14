import { MARKET_TIME_ZONE, type AccountKind, type Order } from "@gemtrade/contracts";
import { useCallback, useMemo, type ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { formatMoney } from "../format/money";
import { createScaledPriceFormatter, formatNumber } from "../lib/format-number";
import {
  groupOrdersByTab,
  ORDER_BOOK_TAB_LABELS,
  ORDER_BOOK_TABS,
  ORDER_STATUS_LABELS,
  orderSymbolLabel,
  type OrderBookTab,
} from "./order-book";
import { useCancelOrder, useTradingInfo } from "./use-trading";

export interface OrderBookProperties {
  readonly accountId: string;
  readonly accountKind: AccountKind;
  readonly orders: readonly Order[];
  readonly canCancel: boolean;
  readonly timeZone?: string;
  /** An extra tab beside the order tabs (the "Lệnh điều kiện" list on base accounts). */
  readonly extraTab?: { readonly label: string; readonly content: ReactNode };
}

const EXTRA_TAB_VALUE = "extra";

type PriceCellProperties = { readonly symbol: string; readonly limitPrice: number };

const TIME_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getPlacedTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = TIME_FORMATTERS.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("vi-VN", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    TIME_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

function formatPlacedTime(placedAt: string, timeZone: string): string {
  return getPlacedTimeFormatter(timeZone).format(new Date(placedAt));
}

/** Stocks, ETFs and CWs trade at price scale 0, so the stored price is already in VND. */
function StockPriceCell({ limitPrice }: PriceCellProperties) {
  return <>{formatNumber(limitPrice)}</>;
}

/** Futures prices are scaled by the contract's priceScale (13000 = 1.300,0 points). */
function FuturesPriceCell({ symbol, limitPrice }: PriceCellProperties) {
  const info = useTradingInfo(symbol);
  if (!info.data) return <>…</>;
  return <>{createScaledPriceFormatter(info.data.priceScale)(limitPrice)}</>;
}

/** US equities trade in USD cents (`priceScale = 2`). */
function UsPriceCell({ limitPrice }: PriceCellProperties) {
  return <>{formatMoney(limitPrice, "USD")}</>;
}

type PriceRenderer = (cell: PriceCellProperties) => ReactNode;

const PRICE_RENDERER_BY_KIND: Readonly<Record<AccountKind, PriceRenderer>> = {
  base: (cell) => <StockPriceCell {...cell} />,
  derivatives: (cell) => <FuturesPriceCell {...cell} />,
  international: (cell) => <UsPriceCell {...cell} />,
};

function OrderRow({
  order,
  timeZone,
  renderPrice,
  showCancel,
  onCancel,
  isCancelling,
}: {
  readonly order: Order;
  readonly timeZone: string;
  readonly renderPrice: PriceRenderer;
  readonly showCancel: boolean;
  readonly onCancel: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly isCancelling: boolean;
}) {
  return (
    <tr className="border-t">
      <td className="py-1.5 pr-2 text-xs">{formatPlacedTime(order.placedAt, timeZone)}</td>
      <td className="py-1.5 pr-2 font-medium">{orderSymbolLabel(order)}</td>
      <td className={`py-1.5 pr-2 ${order.side === "buy" ? "text-up" : "text-down"}`}>
        {order.side === "buy" ? "Mua" : "Bán"}
      </td>
      <td className="py-1.5 pr-2">{order.type}</td>
      <td className="py-1.5 pr-2 text-right">{formatNumber(order.quantity)}</td>
      <td className="py-1.5 pr-2 text-right">
        {order.limitPrice === null ? "MKT" : renderPrice({ symbol: order.symbol, limitPrice: order.limitPrice })}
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

function OrderTabTable({ orders, timeZone, renderPrice, showCancel, onCancel, isCancelling }: {
  readonly orders: readonly Order[];
  readonly timeZone: string;
  readonly renderPrice: PriceRenderer;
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
              timeZone={timeZone}
              renderPrice={renderPrice}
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

export function OrderBook({
  accountId,
  accountKind,
  orders,
  canCancel,
  timeZone = MARKET_TIME_ZONE.vn,
  extraTab,
}: OrderBookProperties) {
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
    <section className="panel p-4">
      <h2 className="mb-3 text-sm font-semibold">Sổ lệnh</h2>
      <Tabs defaultValue="open">
        <TabsList className="h-auto max-w-full flex-wrap justify-start">
          {ORDER_BOOK_TABS.map((tab: OrderBookTab) => (
            <TabsTrigger key={tab} value={tab}>
              {ORDER_BOOK_TAB_LABELS[tab]} ({grouped[tab].length})
            </TabsTrigger>
          ))}
          {extraTab && <TabsTrigger value={EXTRA_TAB_VALUE}>{extraTab.label}</TabsTrigger>}
        </TabsList>
        {ORDER_BOOK_TABS.map((tab: OrderBookTab) => (
          <TabsContent key={tab} value={tab}>
            <OrderTabTable
              orders={grouped[tab]}
              timeZone={timeZone}
              renderPrice={PRICE_RENDERER_BY_KIND[accountKind]}
              showCancel={tab === "open" && canCancel}
              onCancel={handleCancel}
              isCancelling={cancelOrder.isPending}
            />
          </TabsContent>
        ))}
        {extraTab && <TabsContent value={EXTRA_TAB_VALUE}>{extraTab.content}</TabsContent>}
      </Tabs>
    </section>
  );
}
