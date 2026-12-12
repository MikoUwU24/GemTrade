import { DRAWING_KINDS, type Drawing, type DrawingKind } from "@gemtrade/contracts";
import { expect, it } from "vitest";

import { decodeDrawings, encodeDrawings } from "./drawing-codec";

const POINTS: Record<DrawingKind, number> = {
  trend_line: 2, horizontal_line: 1, vertical_line: 1, parallel_channel: 3,
  rectangle: 2, fib_retracement: 2, text: 1,
};
const VARIANTS = [
  { time: "2030-03-04T02:06:00.123Z", price: 25.1, color: "#112233", width: 1 },
  { time: "2030-03-03T17:00:00Z", price: 1_300.5, color: "#fFed09", width: 4 },
];

it.each(DRAWING_KINDS)("round trips %s through the library JSON", (kind) => {
  for (const { time, price, color, width } of VARIANTS) {
    const drawing: Drawing = {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", kind,
      points: Array.from({ length: POINTS[kind] }, (_, index) => ({ time, price: price + index })),
      style: { color, width, ...(kind === "text" ? { text: "Điểm mua" } : {}) },
      drawnAt: "2030-03-04T10:00:00.000Z",
    };
    const encoded = encodeDrawings([drawing]);
    expect(encoded[0]?.kind).toBe(kind.replaceAll("_", "-"));
    expect(decodeDrawings(JSON.parse(JSON.stringify(encoded)))).toEqual([drawing]);
  }
});

it("ignores unknown tools in library JSON", () => {
  expect(decodeDrawings([{ kind: "unknown-tool" }])).toEqual([]);
});

it("encodes and decodes drawings in America/New_York across the 2027-03-14 DST change", () => {
  const ny = "America/New_York";
  const msPerSecond = 1000;
  const drawing: Drawing = {
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    kind: "trend_line",
    points: [
      { time: "2027-03-14T06:59:00.000Z", price: 100 },
      { time: "2027-03-14T07:01:00.000Z", price: 105 },
    ],
    style: { color: "#112233", width: 2 },
    drawnAt: "2027-03-14T15:00:00.000Z",
  };
  const encoded = encodeDrawings([drawing], undefined, ny);
  expect(encoded[0]?.points[0]?.time).toBe(Date.parse("2027-03-14T01:59:00.000Z") / msPerSecond);
  expect(encoded[0]?.points[1]?.time).toBe(Date.parse("2027-03-14T03:01:00.000Z") / msPerSecond);
  expect(decodeDrawings(JSON.parse(JSON.stringify(encoded)), {}, ny)).toEqual([drawing]);
});
