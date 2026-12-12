import { MARKET_TIME_ZONE, type Drawing } from "@gemtrade/contracts";
import type { IChartApi, ISeriesApi, SeriesType } from "lightweight-charts";
import { DrawingManager } from "lightweight-charts-drawing";

import { decodeDrawings, DRAWING_TOOL_IDS, encodeDrawings } from "./drawing-codec";
import type { DrawingLayerFactory } from "./drawing-layer";
import { toChartTime } from "./chart-time";
import { createDrawingProjection } from "./drawing-projection";

const MAX_NOTE_LENGTH = 200;

function encodeProjected(drawings: readonly Drawing[], keys: readonly string[]): string {
  const project = createDrawingProjection(keys, MARKET_TIME_ZONE.vn);
  return JSON.stringify(encodeDrawings(drawings, (iso) => {
    const key = project(iso);
    return key === undefined ? undefined : toChartTime(key, MARKET_TIME_ZONE.vn);
  }, MARKET_TIME_ZONE.vn));
}

function listenForTextEdits(manager: DrawingManager): () => void {
  return manager.on("textEdit", (drawing) => {
    const text = window.prompt("Nội dung ghi chú", drawing.text ?? "")?.trim();
    if (text) manager.update({ ...drawing, text: text.slice(0, MAX_NOTE_LENGTH) });
  });
}

export const createLcdDrawingLayer: DrawingLayerFactory = (chart, series, candleKeys) => {
  const manager = new DrawingManager(chart as IChartApi, series as ISeriesApi<SeriesType>, { keyboard: false });
  const identities = new Map<string, { id: string; drawnAt: string }>();
  let applying = false;
  let locked = false;
  let lastImport: string | undefined;
  const identity = (id: string) => {
    const existing = identities.get(id);
    if (existing) return existing;
    const created = { id: crypto.randomUUID(), drawnAt: new Date().toISOString() };
    identities.set(id, created);
    return created;
  };
  const stopEditing = listenForTextEdits(manager);
  function setDrawings(drawings: readonly Drawing[]): void {
    const encoded = encodeProjected(drawings, candleKeys?.() ?? []);
    if (lastImport === encoded) return;
    applying = true;
    try {
      identities.clear();
      for (const { id, drawnAt } of drawings) identities.set(id, { id, drawnAt });
      manager.importJSON(encoded);
      lastImport = encoded;
    } finally {
      applying = false;
    }
  }
  const cancelTool = () => { manager.cancelPending(); manager.setTool(null); };
  return {
    setDrawings,
    startTool(kind) { if (!locked) manager.setTool(DRAWING_TOOL_IDS[kind]); },
    cancelTool,
    removeSelected() { if (!locked) for (const id of manager.selection()) manager.remove(id); },
    setLocked(next) {
      locked = next;
      if (locked) cancelTool();
      manager.setInteractive(!locked);
    },
    onChange(listener) {
      return manager.on("change", () => {
        if (!applying) {
          lastImport = undefined;
          listener(decodeDrawings(JSON.parse(manager.exportJSON()), { identity }, MARKET_TIME_ZONE.vn));
        }
      });
    },
    dispose() { stopEditing(); manager.destroy(); },
  };
};
