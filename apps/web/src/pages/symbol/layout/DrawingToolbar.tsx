import { DRAWING_KINDS, type DrawingKind } from "@gemtrade/contracts";
import { useCallback, useState, type MouseEvent } from "react";

import type { DrawingLayer } from "../../../chart/drawing-layer";

const LABELS: Record<DrawingKind, string> = {
  trend_line: "Đường xu hướng", horizontal_line: "Đường ngang", vertical_line: "Đường dọc",
  parallel_channel: "Kênh song song", rectangle: "Hình chữ nhật", fib_retracement: "Fibonacci thoái lui", text: "Ghi chú",
};

interface DrawingToolbarProperties {
  readonly layer: DrawingLayer;
  readonly drawingCount: number;
}

export function DrawingToolbar({ layer, drawingCount }: DrawingToolbarProperties) {
  const [locked, setLocked] = useState(false);
  const start = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const kind = DRAWING_KINDS.find((tool) => tool === event.currentTarget.value);
    if (kind !== undefined) layer.startTool(kind);
  }, [layer]);
  const remove = useCallback(() => layer.removeSelected(), [layer]);
  const cancel = useCallback(() => layer.cancelTool(), [layer]);
  const lock = useCallback(() => {
    layer.setLocked(!locked);
    setLocked(!locked);
  }, [layer, locked]);
  return (
    <div role="group" aria-label="Công cụ vẽ" className="flex flex-wrap gap-2 text-xs">
      {DRAWING_KINDS.map((kind) => (
        <button type="button" className="rounded border px-2 py-1 disabled:opacity-50" key={kind} value={kind} onClick={start} disabled={locked}>{LABELS[kind]}</button>
      ))}
      <button type="button" className="rounded border px-2 py-1" onClick={cancel}>Dừng vẽ</button>
      <button type="button" className="rounded border px-2 py-1 disabled:opacity-50" onClick={remove} disabled={locked}>Xóa hình đã chọn</button>
      <button type="button" className="rounded border px-2 py-1" onClick={lock} aria-pressed={locked}>{locked ? "Mở khóa hình vẽ" : "Khóa hình vẽ"}</button>
      <span className="self-center text-muted-foreground" data-testid="drawing-count" data-count={drawingCount}>{`${String(drawingCount)} hình vẽ`}</span>
    </div>
  );
}
