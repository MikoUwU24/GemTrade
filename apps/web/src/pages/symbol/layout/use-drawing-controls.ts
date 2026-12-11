import { CHART_DRAWINGS_PER_SYMBOL_MAX, type Drawing } from "@gemtrade/contracts";
import { useEffect, useRef, useState } from "react";

import type { DrawingLayer } from "../../../chart/drawing-layer";
import type { ChartSurface } from "../../../chart/surface";
import { useToast } from "../../../components/Toaster";
import type { LayoutUpdate } from "./use-chart-layout";

interface DrawingControls {
  readonly drawings: readonly Drawing[];
  readonly update: LayoutUpdate;
  readonly ready: boolean;
}

export function useDrawingControls(surface: ChartSurface | null, { drawings, update, ready }: DrawingControls) {
  const [layer, setLayer] = useState<DrawingLayer | null>(null);
  const applied = useRef<string | undefined>(undefined);
  const toast = useToast();
  useEffect(() => {
    if (!surface) return;
    applied.current = undefined;
    setLayer(surface.attachDrawingLayer());
  }, [surface]);
  useEffect(() => layer?.setLocked(!ready), [layer, ready]);
  useEffect(() => {
    if (!layer) return;
    const next = JSON.stringify(drawings);
    if (applied.current === next) return;
    layer.setDrawings(drawings);
    applied.current = next;
  }, [drawings, layer]);
  useEffect(() => layer?.onChange((next) => {
    if (!ready) {
      layer.setDrawings(drawings);
      return;
    }
    if (next.length > CHART_DRAWINGS_PER_SYMBOL_MAX) {
      layer.setDrawings(drawings);
      toast("Mỗi mã lưu được tối đa 200 hình vẽ.");
      return;
    }
    applied.current = JSON.stringify(next);
    update((previous) => ({ ...previous, drawings: [...next] }));
  }), [drawings, layer, ready, toast, update]);
  return layer;
}
