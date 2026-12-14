import { MARKET_TIME_ZONE, type Drawing } from "@gemtrade/contracts";
import { useEffect, useMemo, useReducer } from "react";

import type { Candle } from "../../../chart-data";
import { createDrawingProjection } from "../../../chart/drawing-projection";
import type { ChartSurface } from "../../../chart/surface";

function formatDate(date: string): string {
  return date.split("-").reverse().join("/");
}

interface BadgesProperties {
  readonly adjustedSince: Readonly<Record<string, string>>;
  readonly drawings: readonly Drawing[];
  readonly candles: readonly Candle[];
  readonly surface: Pick<ChartSurface, "timeToX" | "priceToY" | "onViewportChange">;
  readonly timeZone?: string | undefined;
}

export function AdjustedDrawingBadges({
  adjustedSince,
  drawings,
  candles,
  surface,
  timeZone = MARKET_TIME_ZONE.vn,
}: BadgesProperties) {
  const [, redraw] = useReducer((revision: number) => revision + 1, 0);
  const project = useMemo(
    () => createDrawingProjection(candles.map(({ time }) => time), timeZone),
    [candles, timeZone],
  );
  useEffect(() => {
    redraw();
    return surface.onViewportChange(redraw);
  }, [surface]);
  const badges = drawings.flatMap(({ id, points }) => {
    const date = adjustedSince[id];
    const anchor = points[0];
    if (!date || !anchor) return [];
    const time = project(anchor.time);
    if (time === undefined) return [];
    const x = surface.timeToX(time);
    const y = surface.priceToY(anchor.price);
    return x === null || y === null ? [] : [{ id, date, x, y }];
  });
  if (badges.length === 0) return null;
  return (
    <ul aria-label="Hình vẽ trước điều chỉnh" className="pointer-events-none absolute inset-0 z-10 overflow-hidden text-xs">
      {badges.map(({ id, date, x, y }) => (
        <li key={id} style={{ left: x, top: y }} className="absolute translate-x-1 -translate-y-full whitespace-nowrap rounded border bg-background px-2 py-1 text-muted-foreground">
          trước điều chỉnh ngày {formatDate(date)}
        </li>
      ))}
    </ul>
  );
}
