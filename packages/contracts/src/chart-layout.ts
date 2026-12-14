import { z } from "zod";

import { marketSymbolSchema } from "./markets.js";

export const DRAWING_KINDS = ["trend_line", "horizontal_line", "vertical_line", "parallel_channel", "rectangle", "fib_retracement", "text"] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];
export const CHART_TYPES = ["candle", "line", "area", "heikin_ashi"] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export const CHART_DRAWINGS_PER_SYMBOL_MAX = 200;
export const CHART_DRAWING_SYMBOLS_MAX = 50;
export const CHART_COMPARE_MAX = 3;
const DRAWING_POINTS_MAX = 3;
const DRAWING_WIDTH_MAX = 4;
const DRAWING_TEXT_MAX = 200;
const INDICATORS_LENGTH_MAX = 500;

const POINT_COUNT: Readonly<Record<DrawingKind, number>> = {
  trend_line: 2, horizontal_line: 1, vertical_line: 1, parallel_channel: 3,
  rectangle: 2, fib_retracement: 2, text: 1,
};

const drawingPointSchema = z.object({ time: z.iso.datetime(), price: z.number().positive().finite() });

export const drawingSchema = z.object({
  id: z.uuid(),
  kind: z.enum(DRAWING_KINDS),
  points: z.array(drawingPointSchema).min(1).max(DRAWING_POINTS_MAX),
  style: z.object({
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
    width: z.int().min(1).max(DRAWING_WIDTH_MAX),
    text: z.string().min(1).max(DRAWING_TEXT_MAX).optional(),
  }),
  drawnAt: z.iso.datetime(),
}).refine((drawing) => drawing.points.length === POINT_COUNT[drawing.kind], {
  message: "Wrong number of points for this drawing kind.",
}).refine((drawing) => drawing.kind !== "text" || drawing.style.text !== undefined, {
  message: "A text drawing needs style.text.",
});
export type Drawing = z.infer<typeof drawingSchema>;

export const chartLayoutSchema = z.object({
  chartType: z.enum(CHART_TYPES),
  indicators: z.string().max(INDICATORS_LENGTH_MAX),
  compare: z.array(marketSymbolSchema).max(CHART_COMPARE_MAX)
    .refine((symbols) => new Set(symbols).size === symbols.length, { message: "Compare symbols must be distinct." }),
  layers: z.object({ cost: z.boolean(), orders: z.boolean(), fills: z.boolean(), events: z.boolean(), liquidation: z.boolean() }),
  drawings: z.array(drawingSchema).max(CHART_DRAWINGS_PER_SYMBOL_MAX)
    .refine((drawings) => new Set(drawings.map((drawing) => drawing.id)).size === drawings.length, { message: "Drawing ids must be unique." }),
});
export type ChartLayout = z.infer<typeof chartLayoutSchema>;

export const DEFAULT_CHART_LAYOUT: ChartLayout = {
  chartType: "candle", indicators: "", compare: [],
  layers: { cost: true, orders: true, fills: true, events: true, liquidation: true }, drawings: [],
};

export const chartLayoutResponseSchema = z.object({
  symbol: marketSymbolSchema, version: z.int().positive(), layout: chartLayoutSchema,
  adjustedSince: z.record(z.string(), z.iso.date()),
});
export type ChartLayoutResponse = z.infer<typeof chartLayoutResponseSchema>;
