import { describe, expect, it } from "vitest";

import { CHART_DRAWINGS_PER_SYMBOL_MAX, chartLayoutSchema, drawingSchema } from "./chart-layout.js";

const time = "2030-03-04T03:00:00.000Z";
const base = { id: "7d1f0b2e-1111-4a4a-9a9a-000000000001", style: { color: "#2457d6", width: 1 }, drawnAt: time };
const point = { time, price: 25.3 };
const TWO_POINTS = 2;
const THREE_POINTS = 3;
const EXPECTED_DRAWING_LIMIT = 200;
const OVER_DRAWING_LIMIT = 201;
const UUID_SUFFIX_LENGTH = 12;
const layout = { chartType: "candle", indicators: "", compare: [], layers: { cost: true, orders: true, fills: true, events: true, liquidation: true }, drawings: [] };

describe("drawingSchema", () => {
  it.each([
    ["horizontal_line", 1], ["vertical_line", 1], ["text", 1],
    ["trend_line", TWO_POINTS], ["rectangle", TWO_POINTS], ["fib_retracement", TWO_POINTS], ["parallel_channel", THREE_POINTS],
  ] as const)("%s needs exactly %i points", (kind, count) => {
    const extra = kind === "text" ? { style: { ...base.style, text: "Ghi chú" } } : {};
    expect(drawingSchema.safeParse({ ...base, ...extra, kind, points: Array.from({ length: count }, () => point) }).success).toBe(true);
    expect(drawingSchema.safeParse({ ...base, ...extra, kind, points: Array.from({ length: count + 1 }, () => point) }).success).toBe(false);
    if (kind === "parallel_channel") {
      expect(drawingSchema.safeParse({ ...base, kind, points: [point, point] }).success).toBe(false);
    }
  });

  it("rejects missing text, non-positive price and invalid colour", () => {
    expect(drawingSchema.safeParse({ ...base, kind: "text", points: [point] }).success).toBe(false);
    expect(drawingSchema.safeParse({ ...base, kind: "horizontal_line", points: [{ ...point, price: 0 }] }).success).toBe(false);
    expect(drawingSchema.safeParse({ ...base, style: { color: "red", width: 1 }, kind: "horizontal_line", points: [point] }).success).toBe(false);
  });
});

describe("chartLayoutSchema", () => {
  it("caps drawings at 200", () => {
    expect(CHART_DRAWINGS_PER_SYMBOL_MAX).toBe(EXPECTED_DRAWING_LIMIT);
    const drawings = Array.from({ length: OVER_DRAWING_LIMIT }, (_, index) => ({
      ...base, id: `7d1f0b2e-1111-4a4a-9a9a-${String(index).padStart(UUID_SUFFIX_LENGTH, "0")}`, kind: "horizontal_line", points: [point],
    }));
    expect(chartLayoutSchema.safeParse({ ...layout, drawings }).success).toBe(false);
  });

  it("allows at most three distinct compare symbols", () => {
    expect(chartLayoutSchema.safeParse({ ...layout, compare: ["FPT", "VNM", "HPG"] }).success).toBe(true);
    expect(chartLayoutSchema.safeParse({ ...layout, compare: ["FPT", "VNM", "HPG", "MWG"] }).success).toBe(false);
    expect(chartLayoutSchema.safeParse({ ...layout, compare: ["FPT", "FPT"] }).success).toBe(false);
  });

  it("rejects duplicate drawing ids", () => {
    const drawing = { ...base, kind: "horizontal_line", points: [point] };
    expect(chartLayoutSchema.safeParse({ ...layout, drawings: [drawing, drawing] }).success).toBe(false);
  });
});
