import type { Drawing, DrawingKind } from "@gemtrade/contracts";

export interface DrawingLayer {
  setDrawings(drawings: readonly Drawing[]): void;
  setTimeZone?(timeZone: string): void;
  startTool(kind: DrawingKind): void;
  cancelTool(): void;
  removeSelected(): void;
  setLocked(locked: boolean): void;
  onChange(listener: (drawings: readonly Drawing[]) => void): () => void;
  dispose(): void;
}

export type DrawingLayerFactory = (chart: unknown, series: unknown, candleKeys?: () => readonly string[]) => DrawingLayer;
