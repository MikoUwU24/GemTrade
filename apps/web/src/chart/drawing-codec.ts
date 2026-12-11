import { drawingSchema, type Drawing, type DrawingKind } from "@gemtrade/contracts";

export const DRAWING_TOOL_IDS = {
  trend_line: "trend-line", horizontal_line: "horizontal-line", vertical_line: "vertical-line",
  parallel_channel: "parallel-channel", rectangle: "rectangle", fib_retracement: "fib-retracement", text: "text",
} as const satisfies Record<DrawingKind, string>;

const kindsByTool = new Map<string, DrawingKind>(Object.entries(DRAWING_TOOL_IDS).map(
  ([kind, tool]) => [tool, kind as DrawingKind],
));
const VN_OFFSET_MS = 25_200_000;
const SECOND_MS = 1_000;
const UNTITLED = "Ghi chú";

interface LibraryDrawing {
  readonly id: string;
  readonly kind: string;
  readonly points: readonly { readonly time: unknown; readonly price: number }[];
  readonly style: { readonly color: string; readonly width: number; readonly lineStyle: string };
  readonly text?: string;
  readonly drawnAt?: string;
  readonly sourceTimes?: readonly string[];
  readonly projectedTimes?: readonly unknown[];
}

function encodeTime(iso: string): number {
  return (Date.parse(iso) + VN_OFFSET_MS) / SECOND_MS;
}

function decodeTime(time: unknown, original: string | undefined, projected?: unknown): string | undefined {
  if (original && time === projected) return original;
  if (typeof time === "number" && Number.isFinite(time)) {
    if (original && encodeTime(original) === time) return original;
    const date = new Date(time * SECOND_MS - VN_OFFSET_MS);
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
  }
  if (typeof time !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(time)) return undefined;
  return decodeTime(Date.parse(time) / SECOND_MS, original);
}

export function encodeDrawings(drawings: readonly Drawing[], project?: (iso: string) => unknown): LibraryDrawing[] {
  return drawings.map(({ id, kind, points, style, drawnAt }) => {
    const projected = points.map(({ time, price }) => ({ time: project?.(time) ?? encodeTime(time), price }));
    return {
      id, kind: DRAWING_TOOL_IDS[kind], drawnAt,
      points: projected,
      sourceTimes: points.map(({ time }) => time),
      projectedTimes: projected.map(({ time }) => time),
      style: { color: style.color, width: style.width, lineStyle: "solid" },
      ...(style.text === undefined ? {} : { text: style.text }),
    };
  });
}

interface DecodeOptions {
  readonly identity?: (id: string) => { readonly id: string; readonly drawnAt: string };
}

function decodeStyle(entry: Partial<LibraryDrawing>, kind: DrawingKind) {
  return {
    color: entry.style?.color,
    width: entry.style?.width,
    text: entry.text || (kind === "text" ? UNTITLED : undefined),
  };
}

export function decodeDrawings(value: unknown, options: DecodeOptions = {}): Drawing[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: Partial<LibraryDrawing> | null) => {
    if (!entry || typeof entry.id !== "string" || typeof entry.kind !== "string" || !Array.isArray(entry.points)) return [];
    const kind = kindsByTool.get(entry.kind);
    if (!kind) return [];
    const identity = options.identity?.(entry.id);
    const result = drawingSchema.safeParse({
      id: identity?.id ?? entry.id, kind, drawnAt: entry.drawnAt ?? identity?.drawnAt,
      points: entry.points.map((point, index) => ({
        time: decodeTime(point?.time, entry.sourceTimes?.[index], entry.projectedTimes?.[index]), price: point?.price,
      })),
      style: decodeStyle(entry, kind),
    });
    if (!result.success) return [];
    if (result.data.style.text === undefined) delete result.data.style.text;
    return [result.data];
  });
}
