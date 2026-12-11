import type { Drawing } from "@gemtrade/contracts";
import type { IChartApi, ISeriesApi, SeriesType } from "lightweight-charts";
import { DrawingManager } from "lightweight-charts-drawing";

import { decodeDrawings, DRAWING_TOOL_IDS, encodeDrawings } from "./drawing-codec";
import type { DrawingLayerFactory } from "./drawing-layer";

const MAX_NOTE_LENGTH = 200;

export const createLcdDrawingLayer: DrawingLayerFactory = (chart, series) => {
  const manager = new DrawingManager(chart as IChartApi, series as ISeriesApi<SeriesType>, { keyboard: false });
  const identities = new Map<string, { id: string; drawnAt: string }>();
  let applying = false;
  let locked = false;
  const identity = (id: string) => {
    const existing = identities.get(id);
    if (existing) return existing;
    const created = { id: crypto.randomUUID(), drawnAt: new Date().toISOString() };
    identities.set(id, created);
    return created;
  };
  const stopEditing = manager.on("textEdit", (drawing) => {
    const text = window.prompt("Nội dung ghi chú", drawing.text ?? "")?.trim();
    if (text) manager.update({ ...drawing, text: text.slice(0, MAX_NOTE_LENGTH) });
  });
  function setDrawings(drawings: readonly Drawing[]): void {
    applying = true;
    try {
      identities.clear();
      for (const { id, drawnAt } of drawings) identities.set(id, { id, drawnAt });
      manager.importJSON(encodeDrawings(drawings));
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
        if (!applying) listener(decodeDrawings(JSON.parse(manager.exportJSON()), { identity }));
      });
    },
    dispose() { stopEditing(); manager.destroy(); },
  };
};
