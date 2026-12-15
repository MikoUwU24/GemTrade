import type { ChartLayout, ChartOverlay } from "@gemtrade/contracts";

import type { OverlayDrawing, OverlayLine, OverlayMarker } from "../../../chart/surface";
import type { Candle } from "../../../chart-data";
import { candleTimeMillis, isIntradayTime, vnDateOfCandle } from "../../../chart/chart-time";
import { formatNumber } from "../../../lib/format-number";
import { CONDITIONAL_KIND_LABELS } from "../../../trading/conditional-form";
import { bucketFills, candleForFill } from "./fill-markers";

const DECIMAL_BASE = 10;

interface OverlayRenderInput {
  readonly overlay: ChartOverlay;
  readonly layers: ChartLayout["layers"];
  readonly candles: readonly Candle[];
  readonly priceScale: number;
}

function orderLines(overlay: ChartOverlay, divisor: number): OverlayLine[] {
  const pending: OverlayLine[] = overlay.pendingOrders.flatMap((order) => order.limitPrice === null ? [] : [{
    id: order.id, price: order.limitPrice / divisor,
    label: `${order.side === "buy" ? "Mua" : "Bán"} ${order.type} · ${formatNumber(order.remainingQuantity)}`,
    style: "dashed" as const, tone: order.side === "buy" ? "buy" as const : "sell" as const,
  }]);
  const conditional: OverlayLine[] = overlay.conditionalOrders.map((order) => ({
    id: order.id, price: order.triggerPrice / divisor,
    label: `${CONDITIONAL_KIND_LABELS[order.kind]}${order.side === "buy" ? " (mua)" : ""} · ${formatNumber(order.quantity)}`,
    style: "dashed", tone: order.kind === "stop_loss" ? "stop" : "take", ocoGroupId: order.ocoGroupId,
  }));
  return [...pending, ...conditional];
}

function eventMarkers(overlay: ChartOverlay, candles: readonly Candle[]): OverlayMarker[] {
  return overlay.events.flatMap((event) => {
    const sameDay = candles.find((candidate) => vnDateOfCandle(candidate.time) === event.date);
    const candle = sameDay ?? (isIntradayTime(candles[0]?.time ?? "")
      ? undefined : candleForFill(candles, `${event.date}T05:00:00.000Z`));
    return candle === undefined ? [] : [{ time: candle.time, position: "axis" as const, shape: "circle" as const, text: event.title }];
  });
}

export function buildOverlayDrawing(input: OverlayRenderInput): OverlayDrawing {
  const { overlay, layers, candles, priceScale } = input;
  const divisor = DECIMAL_BASE ** priceScale;
  const lines: OverlayLine[] = [];
  if (layers.cost && overlay.position !== null && overlay.position.quantity !== 0) {
    lines.push({ id: "cost", price: overlay.position.avgPrice / divisor, label: `Giá vốn · ${formatNumber(Math.abs(overlay.position.quantity))}`, style: "solid", tone: "cost" });
  }
  if (layers.orders) lines.push(...orderLines(overlay, divisor));
  if (layers.liquidation && overlay.liquidationPrice !== null) {
    lines.push({ id: "liquidation", price: overlay.liquidationPrice / divisor, label: "Giá thanh lý ước tính", style: "dashed", tone: "liquidation" });
  }
  return {
    lines,
    markers: [
      ...(layers.fills ? bucketFills(overlay.fills, candles, priceScale) : []),
      ...(layers.events ? eventMarkers(overlay, candles) : []),
    ].sort((left, right) => candleTimeMillis(left.time) - candleTimeMillis(right.time)),
  };
}
