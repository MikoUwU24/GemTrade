import type { Drawing } from "@gemtrade/contracts";

import type { DrawingLayer, DrawingLayerFactory } from "./drawing-layer";

interface Attachment {
  readonly chart: unknown;
  readonly series: unknown;
  readonly candleKeys?: () => readonly string[];
}

export function createAttachedDrawingLayer({ chart, series, candleKeys }: Attachment, create: DrawingLayerFactory) {
  let drawings: readonly Drawing[] = [];
  let locked = false;
  let timeZone: string | undefined;
  let inner = create(chart, series, candleKeys);
  const callbacks = new Set<(drawings: readonly Drawing[]) => void>();
  const record = (next: readonly Drawing[]) => {
    drawings = next;
    for (const callback of callbacks) callback(next);
  };
  let unsubscribe = inner.onChange(record);
  const port: DrawingLayer = {
    setDrawings(next) { drawings = next; inner.setDrawings(next); },
    setTimeZone(next) { timeZone = next; inner.setTimeZone?.(next); },
    startTool(kind) { inner.startTool(kind); },
    cancelTool() { inner.cancelTool(); },
    removeSelected() { inner.removeSelected(); },
    setLocked(next) { locked = next; inner.setLocked(next); },
    onChange(callback) { callbacks.add(callback); return () => { callbacks.delete(callback); }; },
    dispose() { unsubscribe(); callbacks.clear(); inner.dispose(); },
  };
  return {
    port,
    refreshProjection() { if (drawings.length > 0) inner.setDrawings(drawings); },
    reattach(nextSeries: unknown) {
      unsubscribe();
      inner.dispose();
      inner = create(chart, nextSeries, candleKeys);
      if (timeZone !== undefined) inner.setTimeZone?.(timeZone);
      inner.setDrawings(drawings);
      inner.setLocked(locked);
      unsubscribe = inner.onChange(record);
    },
  };
}
