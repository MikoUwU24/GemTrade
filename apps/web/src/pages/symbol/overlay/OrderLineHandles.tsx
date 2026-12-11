import { useCallback, useEffect, useState } from "react";

import type { ChartSurface, OverlayLine } from "../../../chart/surface";

interface ConditionalReference { readonly id: string; readonly ocoGroupId: string | null }
interface OrderLineHandlesProperties {
  readonly surface: ChartSurface;
  readonly lines: readonly OverlayLine[];
  readonly pendingIds: readonly string[];
  readonly conditionalOrders: readonly ConditionalReference[];
  readonly onCancelOrder: (id: string) => void;
  readonly onCancelConditional: (id: string) => void;
}

export function OrderLineHandles({ surface, lines, pendingIds, conditionalOrders, onCancelOrder, onCancelConditional }: OrderLineHandlesProperties) {
  const [revision, setRevision] = useState(0);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  useEffect(() => surface.onViewportChange(() => setRevision((value) => value + 1)), [surface]);
  const pending = new Set(pendingIds);
  const conditional = new Map(conditionalOrders.map((order) => [order.id, order]));
  const cancellable = lines.filter((line) => pending.has(line.id) || conditional.has(line.id));
  const confirmed = cancellable.find((line) => line.id === confirmId);
  const confirm = useCallback(() => {
    if (!confirmed) return;
    if (pendingIds.includes(confirmed.id)) onCancelOrder(confirmed.id);
    else onCancelConditional(confirmed.id);
    setConfirmId(null);
  }, [confirmed, pendingIds, onCancelOrder, onCancelConditional]);
  const dismiss = useCallback(() => setConfirmId(null), []);
  return (
    <div className="pointer-events-none absolute inset-0 z-10" data-revision={revision}>
      {cancellable.map((line) => {
        const y = surface.priceToY(line.price);
        return y === null ? null : (
          <button key={line.id} type="button" className="pointer-events-auto absolute right-12 rounded bg-background px-1 text-xs shadow"
            // eslint-disable-next-line react/jsx-no-bind -- Each handle selects its own order id.
            style={{ top: y }} aria-label={`Hủy ${line.label}`} onClick={() => setConfirmId(line.id)}>×</button>
        );
      })}
      {confirmed && (
        <div role="dialog" aria-label="Xác nhận hủy" className="pointer-events-auto absolute right-12 top-2 rounded border bg-background p-2 text-sm shadow">
          <p>{conditional.get(confirmed.id)?.ocoGroupId ? "Hủy cả cặp OCO?" : "Hủy lệnh?"}</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={confirm}>Xác nhận hủy</button>
            <button type="button" onClick={dismiss}>Không</button>
          </div>
        </div>
      )}
    </div>
  );
}
