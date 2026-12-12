import { MARKET_TIME_ZONE, drawingSchema, type Drawing, type DrawingKind } from "@gemtrade/contracts";
import { wallClockUtcMs, zonedMidnightMs, zonedWallTimeToUtcMs } from "@gemtrade/trading-core";

export const DRAWING_TOOL_IDS = {
  trend_line: "trend-line", horizontal_line: "horizontal-line", vertical_line: "vertical-line",
  parallel_channel: "parallel-channel", rectangle: "rectangle", fib_retracement: "fib-retracement", text: "text",
} as const satisfies Record<DrawingKind, string>;

const kindsByTool = new Map<string, DrawingKind>(Object.entries(DRAWING_TOOL_IDS).map(
  ([kind, tool]) => [tool, kind as DrawingKind],
));
const SECOND_MS = 1_000;
const MONTH_INDEX_OFFSET = 1;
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

function encodeTime(iso: string, timeZone: string): number {
  return wallClockUtcMs(Date.parse(iso), timeZone) / SECOND_MS;
}

function decodeNumericTime(
  time: number,
  original: string | undefined,
  timeZone: string,
): string | undefined {
  if (original && encodeTime(original, timeZone) === time) return original;
  const wallClock = new Date(time * SECOND_MS);
  if (!Number.isFinite(wallClock.getTime())) return undefined;
  const utcMs = zonedWallTimeToUtcMs(
    {
      year: wallClock.getUTCFullYear(),
      month: wallClock.getUTCMonth() + MONTH_INDEX_OFFSET,
      day: wallClock.getUTCDate(),
      hour: wallClock.getUTCHours(),
      minute: wallClock.getUTCMinutes(),
      second: wallClock.getUTCSeconds(),
    },
    timeZone,
  );
  return Number.isFinite(utcMs) ? new Date(utcMs).toISOString() : undefined;
}

function decodeTime(input: {
  readonly time: unknown;
  readonly original: string | undefined;
  readonly projected?: unknown;
  readonly timeZone?: string;
}): string | undefined {
  const { time, original, projected, timeZone = MARKET_TIME_ZONE.vn } = input;
  if (original && time === projected) return original;
  if (typeof time === "number" && Number.isFinite(time)) {
    return decodeNumericTime(time, original, timeZone);
  }
  if (typeof time !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(time)) return undefined;
  if (original && time === original.slice(0, "YYYY-MM-DD".length)) return original;
  const utcMs = zonedMidnightMs(time, timeZone);
  return Number.isFinite(utcMs) ? new Date(utcMs).toISOString() : undefined;
}

export function encodeDrawings(
  drawings: readonly Drawing[],
  project?: (iso: string) => unknown,
  timeZone: string = MARKET_TIME_ZONE.vn,
): LibraryDrawing[] {
  return drawings.map(({ id, kind, points, style, drawnAt }) => {
    const projected = points.map(({ time, price }) => ({ time: project?.(time) ?? encodeTime(time, timeZone), price }));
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

export function decodeDrawings(
  value: unknown,
  options: DecodeOptions = {},
  timeZone: string = MARKET_TIME_ZONE.vn,
): Drawing[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: Partial<LibraryDrawing> | null) => {
    if (!entry || typeof entry.id !== "string" || typeof entry.kind !== "string" || !Array.isArray(entry.points)) return [];
    const kind = kindsByTool.get(entry.kind);
    if (!kind) return [];
    const identity = options.identity?.(entry.id);
    const result = drawingSchema.safeParse({
      id: identity?.id ?? entry.id, kind, drawnAt: entry.drawnAt ?? identity?.drawnAt,
      points: entry.points.map((point, index) => ({
        time: decodeTime({
          time: point?.time,
          original: entry.sourceTimes?.[index],
          projected: entry.projectedTimes?.[index],
          timeZone,
        }),
        price: point?.price,
      })),
      style: decodeStyle(entry, kind),
    });
    if (!result.success) return [];
    if (result.data.style.text === undefined) delete result.data.style.text;
    return [result.data];
  });
}
