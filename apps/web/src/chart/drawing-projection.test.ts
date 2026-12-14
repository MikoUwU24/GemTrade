import type { Drawing } from "@gemtrade/contracts";
import { expect, it } from "vitest";

import { decodeDrawings, encodeDrawings } from "./drawing-codec";
import { createDrawingProjection } from "./drawing-projection";
import { toChartTime } from "./chart-time";

it("projects a Monday daily drawing to Monday's first intraday candle without changing its saved anchor", () => {
  const friday = String(Date.parse("2030-03-01T07:00:00.000Z"));
  const monday = String(Date.parse("2030-03-04T02:00:00.000Z"));
  const midnight = "2030-03-03T17:00:00.000Z";
  const drawing: Drawing = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", kind: "vertical_line", drawnAt: midnight,
    points: [{ time: midnight, price: 44_500 }], style: { color: "#4455ff", width: 2 },
  };
  const projected = createDrawingProjection([friday, monday]);
  expect(projected(midnight)).toBe(monday);
  const encoded = encodeDrawings([drawing], (iso) => {
    const anchor = projected(iso);
    return anchor === undefined ? undefined : toChartTime(anchor);
  });
  expect(encoded[0]?.points[0]?.time).toBe(toChartTime(monday));
  expect(decodeDrawings(JSON.parse(JSON.stringify(encoded)))).toEqual([drawing]);
});

it("projects daily drawings in America/New_York across the 2027-03-14 DST change", () => {
  const ny = "America/New_York";
  const mar14Bar = String(Date.parse("2027-03-14T07:01:00.000Z"));
  const mar15Bar = String(Date.parse("2027-03-15T13:30:00.000Z"));
  const projected = createDrawingProjection([mar14Bar, mar15Bar], ny);
  expect(projected("2027-03-15T04:00:00.000Z")).toBe(mar15Bar);
  expect(projected("2027-03-15T03:59:00.000Z")).toBe(mar14Bar);
});
