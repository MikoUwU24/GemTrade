import type { Drawing } from "@gemtrade/contracts";

import type { DrawingLayer, DrawingLayerFactory } from "./drawing-layer";

export function createAttachedDrawingLayer(chart: unknown, series: unknown, create: DrawingLayerFactory) {
  let drawings: readonly Drawing[] = [];
  let locked = false;
  let inner = create(chart, series);
  const callbacks = new Set<(drawings: readonly Drawing[]) => void>();
  const record = (next: readonly Drawing[]) => {
    drawings = next;
    for (const callback of callbacks) callback(next);
  };
  let unsubscribe = inner.onChange(record);
  const port: DrawingLayer = {
    setDrawings(next) { drawings = next; inner.setDrawings(next); },
    startTool(kind) { inner.startTool(kind); },
    cancelTool() { inner.cancelTool(); },
    removeSelected() { inner.removeSelected(); },
    setLocked(next) { locked = next; inner.setLocked(next); },
    onChange(callback) { callbacks.add(callback); return () => { callbacks.delete(callback); }; },
    dispose() { unsubscribe(); callbacks.clear(); inner.dispose(); },
  };
  return {
    port,
    reattach(nextSeries: unknown) {
      unsubscribe();
      inner.dispose();
      inner = create(chart, nextSeries);
      inner.setDrawings(drawings);
      inner.setLocked(locked);
      unsubscribe = inner.onChange(record);
    },
  };
}
