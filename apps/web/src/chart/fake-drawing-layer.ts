import type { Drawing } from "@gemtrade/contracts";
import { vi } from "vitest";

import type { DrawingLayer } from "./drawing-layer";

export function createFakeDrawingLayer() {
  const listeners = new Set<(drawings: readonly Drawing[]) => void>();
  return {
    setDrawings: vi.fn(), startTool: vi.fn(), cancelTool: vi.fn(), removeSelected: vi.fn(), setLocked: vi.fn(),
    onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() { listeners.clear(); },
    emitChange(drawings: readonly Drawing[]) { for (const listener of listeners) listener(drawings); },
  } satisfies DrawingLayer & { emitChange(drawings: readonly Drawing[]): void };
}
