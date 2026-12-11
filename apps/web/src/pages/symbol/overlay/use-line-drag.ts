import type { TickTable } from "@gemtrade/contracts";
import { tickSizeAt } from "@gemtrade/trading-core";
import { useState, type PointerEvent } from "react";

import type { ChartSurface, OverlayLine } from "../../../chart/surface";

interface LineDragInput {
  readonly surface: ChartSurface;
  readonly line: OverlayLine;
  readonly tickTable: TickTable;
  readonly priceScale: number;
  readonly onDrop: (scaledPrice: number) => void;
}
const DECIMAL_BASE = 10;

export function snapToTick(price: number, tickTable: TickTable): number {
  const raw = Math.max(1, Math.round(price));
  const tick = tickSizeAt(raw, tickTable);
  return Math.max(tick, Math.round(raw / tick) * tick);
}

export function useLineDrag({ surface, line, tickTable, priceScale, onDrop }: LineDragInput) {
  const [dragging, setDragging] = useState(false);
  const [previewPrice, setPreviewPrice] = useState<number | null>(null);
  const divisor = DECIMAL_BASE ** priceScale;
  const priceAt = (event: PointerEvent<HTMLElement>): number | null => {
    const top = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect().top ?? 0;
    const displayPrice = surface.yToPrice(event.clientY - top);
    return displayPrice === null ? null : snapToTick(displayPrice * divisor, tickTable);
  };
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    if (!dragging) return;
    setPreviewPrice(priceAt(event));
  };
  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    if (!dragging) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
    const price = priceAt(event);
    setPreviewPrice(null);
    if (price !== null && price !== Math.round(line.price * divisor)) onDrop(price);
  };
  const reset = () => { setDragging(false); setPreviewPrice(null); };
  return { previewPrice, onPointerDown, onPointerMove, onPointerUp, reset };
}
