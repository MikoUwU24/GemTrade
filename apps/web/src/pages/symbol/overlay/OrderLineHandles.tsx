import type { OrderSide, TickTable } from "@gemtrade/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";

import { messageForError } from "../../../auth/error-messages";
import type { ChartSurface, OverlayLine } from "../../../chart/surface";
import { conditionalSubmitErrorMessage } from "../../../trading/conditional-form";
import { RepriceDialog } from "./RepriceDialog";
import { useLineDrag } from "./use-line-drag";

interface ConditionalReference { readonly id: string; readonly ocoGroupId: string | null; readonly side: OrderSide }
const DECIMAL_BASE = 10;
interface OrderLineHandlesProperties {
  readonly surface: ChartSurface;
  readonly lines: readonly OverlayLine[];
  readonly pendingIds: readonly string[];
  readonly conditionalOrders: readonly ConditionalReference[];
  readonly onCancelOrder: (id: string) => void;
  readonly onCancelConditional: (id: string) => void;
  readonly replaceableIds?: readonly string[];
  readonly tickTable?: TickTable;
  readonly priceScale?: number;
  readonly onReplaceOrder?: (id: string, price: number) => Promise<void>;
  readonly onReplaceConditional?: (id: string, price: number) => Promise<void>;
}

interface LineHandleProperties {
  readonly surface: ChartSurface;
  readonly line: OverlayLine;
  readonly onCancel: (id: string) => void;
  readonly onDrop: (id: string, price: number) => void;
  readonly tickTable?: TickTable;
  readonly priceScale: number;
  readonly replaceable: boolean;
}

function LineHandle({ surface, line, onCancel, onDrop, tickTable, priceScale, replaceable }: LineHandleProperties) {
  const drop = useCallback((price: number) => onDrop(line.id, price), [line.id, onDrop]);
  const drag = useLineDrag({ surface, line, tickTable: tickTable ?? [{ minPrice: 0, tick: 1 }], priceScale, onDrop: drop });
  const divisor = DECIMAL_BASE ** priceScale;
  const y = surface.priceToY(drag.previewPrice === null ? line.price : drag.previewPrice / divisor);
  const cancel = useCallback(() => onCancel(line.id), [line.id, onCancel]);
  if (y === null) return null;
  return (
    <div className="pointer-events-auto absolute right-12 flex items-center gap-1 rounded bg-background px-1 text-xs shadow" style={{ top: y }}>
      {replaceable && tickTable && (
        <button type="button" aria-label={`Kéo ${line.label}`} className="cursor-ns-resize touch-none"
          onPointerDown={drag.onPointerDown} onPointerMove={drag.onPointerMove} onPointerUp={drag.onPointerUp}>↕</button>
      )}
      <button type="button" aria-label={`Hủy ${line.label}`} onClick={cancel}>×</button>
    </div>
  );
}

// eslint-disable-next-line max-lines-per-function -- The line controls share one confirmation state and must close over the same order snapshot.
export function OrderLineHandles(props: OrderLineHandlesProperties) {
  const { surface, lines, pendingIds, conditionalOrders, onCancelOrder, onCancelConditional,
    replaceableIds = [], tickTable, priceScale = 0, onReplaceOrder, onReplaceConditional } = props;
  const [revision, setRevision] = useState(0);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [reprice, setReprice] = useState<{ id: string; price: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => surface.onViewportChange(() => setRevision((value) => value + 1)), [surface]);
  const pending = new Set(pendingIds);
  const conditional = useMemo(() => new Map(conditionalOrders.map((order) => [order.id, order])), [conditionalOrders]);
  const cancellable = lines.filter((line) => pending.has(line.id) || conditional.has(line.id));
  const confirmed = cancellable.find((line) => line.id === confirmId);
  const repriced = cancellable.find((line) => line.id === reprice?.id);
  const chooseCancel = useCallback((id: string) => setConfirmId(id), []);
  const chooseReprice = useCallback((id: string, price: number) => { setError(null); setReprice({ id, price }); }, []);
  const confirmCancel = useCallback(() => {
    if (!confirmed) return;
    if (pendingIds.includes(confirmed.id)) onCancelOrder(confirmed.id);
    else onCancelConditional(confirmed.id);
    setConfirmId(null);
  }, [confirmed, pendingIds, onCancelOrder, onCancelConditional]);
  const dismissCancel = useCallback(() => setConfirmId(null), []);
  const dismissReprice = useCallback(() => { setReprice(null); setError(null); }, []);
  const confirmReprice = useCallback(async () => {
    if (!reprice || busy) return;
    const isPending = pendingIds.includes(reprice.id);
    const action = isPending ? onReplaceOrder : onReplaceConditional;
    if (!action) return;
    setBusy(true);
    try {
      await action(reprice.id, reprice.price);
      setReprice(null);
      setError(null);
    } catch (cause) {
      const condSide = conditional.get(reprice.id)?.side ?? "sell";
      setError(isPending ? messageForError(cause) : conditionalSubmitErrorMessage(cause, condSide));
    } finally {
      setBusy(false);
    }
  }, [reprice, busy, pendingIds, onReplaceOrder, onReplaceConditional, conditional]);
  return (
    <div className="pointer-events-none absolute inset-0 z-10" data-revision={revision}>
      {cancellable.map((line) => (
        <LineHandle key={line.id} surface={surface} line={line} onCancel={chooseCancel} onDrop={chooseReprice}
          tickTable={tickTable} priceScale={priceScale} replaceable={replaceableIds.includes(line.id)} />
      ))}
      {confirmed && (
        <div role="dialog" aria-label="Xác nhận hủy" className="pointer-events-auto absolute right-12 top-2 rounded border bg-background p-2 text-sm shadow">
          <p>{conditional.get(confirmed.id)?.ocoGroupId ? "Hủy cả cặp OCO?" : "Hủy lệnh?"}</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={confirmCancel}>Xác nhận hủy</button>
            <button type="button" onClick={dismissCancel}>Không</button>
          </div>
        </div>
      )}
      {reprice && repriced && <RepriceDialog oldPrice={Math.round(repriced.price * DECIMAL_BASE ** priceScale)} newPrice={reprice.price}
        priceScale={priceScale} onConfirm={confirmReprice} onCancel={dismissReprice} error={error} busy={busy} />}
    </div>
  );
}
