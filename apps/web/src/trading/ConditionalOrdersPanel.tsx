import type { AccountKind, ConditionalOrder, Order } from "@gemtrade/contracts";
import { useCallback, useState } from "react";
import { createScaledPriceFormatter, formatNumber } from "../lib/format-number";
import { conditionalKindLabel, conditionalStatusLabel, formatIsoDateVn } from "./conditional-form";
import { useCancelConditionalOrder, useConditionalOrders, useTradingInfo } from "./use-trading";

export interface ConditionalOrdersPanelProperties {
  readonly accountId: string;
  readonly accountKind?: AccountKind;
  /** Today's orders, to tell an exit still waiting on its parent order. */
  readonly orders: readonly Order[];
  readonly canCancel: boolean;
}

function FuturesPriceCell({ symbol, price }: { readonly symbol: string; readonly price: number }) {
  const info = useTradingInfo(symbol);
  if (!info.data) return <>…</>;
  return <>{createScaledPriceFormatter(info.data.priceScale)(price)}</>;
}

function ConditionalPrice({
  accountKind,
  symbol,
  price,
}: {
  readonly accountKind: AccountKind;
  readonly symbol: string;
  readonly price: number;
}) {
  if (accountKind === "derivatives") return <FuturesPriceCell symbol={symbol} price={price} />;
  return <>{formatNumber(price)}</>;
}

function SentOrderCell({ order, accountKind }: { readonly order: ConditionalOrder; readonly accountKind: AccountKind }) {
  if (order.orderType !== "LO" || order.limitPrice === null) return <>MP</>;
  return (
    <>
      LO giá <ConditionalPrice accountKind={accountKind} symbol={order.symbol} price={order.limitPrice} />
    </>
  );
}

function CancelCell({
  order,
  onConfirm,
  isCancelling,
}: {
  readonly order: ConditionalOrder;
  readonly onConfirm: (id: string) => void;
  readonly isCancelling: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const ask = useCallback(() => setConfirming(true), []);
  const dismiss = useCallback(() => setConfirming(false), []);
  const confirm = useCallback(() => {
    setConfirming(false);
    onConfirm(order.id);
  }, [onConfirm, order.id]);
  if (!confirming) {
    return (
      <button type="button" onClick={ask} disabled={isCancelling} className="rounded border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-50">
        Hủy
      </button>
    );
  }
  return (
    <span role="group" aria-label={`Xác nhận hủy lệnh điều kiện ${order.symbol}`} className="flex items-center justify-end gap-1">
      <span className="text-muted-foreground">{order.ocoGroupId === null ? "Hủy lệnh?" : "Hủy cả cặp OCO?"}</span>
      <button type="button" onClick={confirm} className="rounded border border-destructive px-2 py-0.5 text-xs text-destructive">
        Xác nhận hủy
      </button>
      <button type="button" onClick={dismiss} className="rounded border px-2 py-0.5 text-xs">
        Không
      </button>
    </span>
  );
}

function ConditionalRow({
  row,
  accountKind,
  orders,
  canCancel,
  onCancel,
  isCancelling,
}: {
  readonly row: ConditionalOrder;
  readonly accountKind: AccountKind;
  readonly orders: readonly Order[];
  readonly canCancel: boolean;
  readonly onCancel: (id: string) => void;
  readonly isCancelling: boolean;
}) {
  return (
    <tr className="border-t">
      <td className="py-1.5 pr-2 font-medium">{row.symbol}</td>
      <td className={`py-1.5 pr-2 ${row.side === "buy" ? "text-up" : "text-down"}`}>
        {row.side === "buy" ? "Mua" : "Bán"}
      </td>
      <td className="py-1.5 pr-2">{conditionalKindLabel(row)}</td>
      <td className="py-1.5 pr-2 text-right">
        <ConditionalPrice accountKind={accountKind} symbol={row.symbol} price={row.triggerPrice} />
      </td>
      <td className="py-1.5 pr-2">
        <SentOrderCell order={row} accountKind={accountKind} />
      </td>
      <td className="py-1.5 pr-2 text-right">{formatNumber(row.quantity)}</td>
      <td className="py-1.5 pr-2">{conditionalStatusLabel(row, orders)}</td>
      <td className="py-1.5 pr-2">{formatIsoDateVn(row.expiresOn)}</td>
      {canCancel && (
        <td className="py-1.5 text-right">
          {row.status === "active" && <CancelCell order={row} onConfirm={onCancel} isCancelling={isCancelling} />}
        </td>
      )}
    </tr>
  );
}

/** "Lệnh điều kiện" tab (F-26, FR1): every conditional of the account, newest first. */
export function ConditionalOrdersPanel({
  accountId,
  accountKind = "base",
  orders,
  canCancel,
}: ConditionalOrdersPanelProperties) {
  const query = useConditionalOrders(accountId);
  const cancel = useCancelConditionalOrder(accountId);
  const handleCancel = useCallback((id: string) => cancel.mutate(id), [cancel]);
  const rows = query.data ?? [];
  if (rows.length === 0) {
    return <p className="py-6 text-center text-xs text-muted-foreground">{query.isLoading ? "Đang tải…" : "Chưa có lệnh điều kiện."}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1.5 pr-2">Mã</th>
            <th className="py-1.5 pr-2">Chiều</th>
            <th className="py-1.5 pr-2">Loại</th>
            <th className="py-1.5 pr-2 text-right">Giá kích hoạt</th>
            <th className="py-1.5 pr-2">Lệnh gửi</th>
            <th className="py-1.5 pr-2 text-right">KL</th>
            <th className="py-1.5 pr-2">Trạng thái</th>
            <th className="py-1.5 pr-2">Hết hạn</th>
            {canCancel && <th className="py-1.5 text-right" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <ConditionalRow
              key={row.id}
              row={row}
              accountKind={accountKind}
              orders={orders}
              canCancel={canCancel}
              onCancel={handleCancel}
              isCancelling={cancel.isPending}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
