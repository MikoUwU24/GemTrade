import type { Drawing } from "@gemtrade/contracts";
import { expect, it, vi } from "vitest";

import { createAttachedDrawingLayer } from "./attached-drawing-layer";
import { createFakeDrawingLayer } from "./fake-drawing-layer";

it("reattaches edited drawings, lock and subscriptions to a replacement series", () => {
  const old = createFakeDrawingLayer();
  const replacement = createFakeDrawingLayer();
  const factory = vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(replacement);
  const chart = {};
  const nextSeries = {};
  const candleKeys = () => [];
  const layer = createAttachedDrawingLayer({ chart, series: {}, candleKeys }, factory);
  const change = vi.fn();
  layer.port.onChange(change);
  const now = "2030-03-04T02:10:00.000Z";
  const drawn: Drawing = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", kind: "horizontal_line",
    points: [{ time: now, price: 44_500 }], style: { color: "#123456", width: 2 }, drawnAt: now,
  };
  old.emitChange([drawn]);
  change.mockClear();
  layer.port.setLocked(true);
  layer.reattach(nextSeries);
  expect(factory).toHaveBeenLastCalledWith(chart, nextSeries, candleKeys);
  expect(replacement.setDrawings).toHaveBeenCalledExactlyOnceWith([drawn]);
  expect(replacement.setLocked).toHaveBeenCalledExactlyOnceWith(true);
  old.emitChange([]);
  expect(change).not.toHaveBeenCalled();
  replacement.emitChange([]);
  expect(change).toHaveBeenCalledExactlyOnceWith([]);
});
