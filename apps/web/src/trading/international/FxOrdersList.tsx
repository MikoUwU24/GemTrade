import type { FxOrder, FxOrderStatus } from "@gemtrade/contracts";
import { useCallback, useState, type MouseEvent } from "react";
import { messageForError } from "../../auth/error-messages";
import { formatMoney } from "../../format/money";
import { useCancelFxOrder } from "../use-trading";

export interface FxOrdersListProperties {
  readonly orders: readonly FxOrder[];
  readonly canCancel?: boolean;
}

const FX_STATUS_LABELS: Readonly<Record<FxOrderStatus, string>> = {
  pending: "Đang chờ",
  filled: "Đã khớp",
  cancelled: "Đã hủy",
  expired: "Hết hạn",
};

const RATE_DISPLAY_DECIMALS = 4;

/**
 * The stored rate is a dot-decimal string with 8 places ("149.85000000"); show it like the
 * indicative rate in FxDialog: comma decimals, 4 places, truncated (string math, no float).
 */
function formatExecutionRate(rate: string): string {
  const [whole = "0", fraction = ""] = rate.split(".");
  return `${whole},${fraction.padEnd(RATE_DISPLAY_DECIMALS, "0").slice(0, RATE_DISPLAY_DECIMALS)}`;
}

function FxOrderRow({
  order,
  canCancel,
  isCancelling,
  onCancel,
}: {
  readonly order: FxOrder;
  readonly canCancel: boolean;
  readonly isCancelling: boolean;
  readonly onCancel: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <tr className="border-t">
      <td className="py-1.5 pr-2 font-medium">
        {order.from} → {order.to}
      </td>
      <td className="py-1.5 pr-2 text-right">{formatMoney(order.amount, order.from)}</td>
      <td className="py-1.5 pr-2 text-right">
        {order.amountTo !== null ? formatMoney(order.amountTo, order.to) : "—"}
      </td>
      <td className="py-1.5 pr-2 text-right">{order.rate === null ? "—" : formatExecutionRate(order.rate)}</td>
      <td className="py-1.5 pr-2">{FX_STATUS_LABELS[order.status]}</td>
      {canCancel && (
        <td className="py-1.5 text-right">
          {order.status === "pending" && (
            <button
              type="button"
              data-fx-order-id={order.id}
              disabled={isCancelling}
              onClick={onCancel}
              className="rounded border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-50"
            >
              Hủy
            </button>
          )}
        </td>
      )}
    </tr>
  );
}

function FxOrdersTable({
  orders,
  canCancel,
  isCancelling,
  onCancel,
}: {
  readonly orders: readonly FxOrder[];
  readonly canCancel: boolean;
  readonly isCancelling: boolean;
  readonly onCancel: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  if (orders.length === 0) {
    return <p className="py-4 text-center text-xs text-muted-foreground">Chưa có lệnh đổi tiền.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1.5 pr-2">Cặp tiền</th>
            <th className="py-1.5 pr-2 text-right">Số tiền đổi</th>
            <th className="py-1.5 pr-2 text-right">Số tiền nhận</th>
            <th className="py-1.5 pr-2 text-right">Tỷ giá</th>
            <th className="py-1.5 pr-2">Trạng thái</th>
            {canCancel && <th className="py-1.5 text-right" />}
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <FxOrderRow
              key={order.id}
              order={order}
              canCancel={canCancel}
              isCancelling={isCancelling}
              onCancel={onCancel}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FxOrdersList({ orders, canCancel = true }: FxOrdersListProperties) {
  const cancelMutation = useCancelFxOrder();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleCancel = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const orderId = event.currentTarget.dataset["fxOrderId"];
      if (!orderId) return;
      setErrorMessage(null);
      cancelMutation.mutate(orderId, {
        onError: (error) => setErrorMessage(messageForError(error)),
      });
    },
    [cancelMutation],
  );

  return (
    <section className="panel p-4">
      <h2 className="mb-3 text-sm font-semibold">Lệnh đổi tiền</h2>
      {errorMessage && (
        <p role="alert" className="mb-2 text-xs text-destructive">
          {errorMessage}
        </p>
      )}
      <FxOrdersTable
        orders={orders}
        canCancel={canCancel}
        isCancelling={cancelMutation.isPending}
        onCancel={handleCancel}
      />
    </section>
  );
}
