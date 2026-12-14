import { INDICATOR_CATALOG, indicatorParamsSchema, type IndicatorId, type IndicatorParams } from "@gemtrade/contracts";
import { historyBars } from "@gemtrade/indicators-ts";

export const MAX_SMA_LINES = 5;
const MAX_PER_OTHER_ID = 1;
const BASE_VISIBLE_BARS = 1000;
const MAX_BARS_LIMIT = 5000;

const PARAM_NAMES = new Map(
  INDICATOR_CATALOG.map((spec) => [spec.id as string, spec.params.map((parameter) => parameter.name)]),
);

function parseEntry(entry: string): IndicatorParams | null {
  const [id = "", ...rawValues] = entry.split(":");
  const names = PARAM_NAMES.get(id);
  if (!names || rawValues.length !== names.length) return null;
  const values = rawValues.map((raw) => (raw.trim() === "" ? Number.NaN : Number(raw)));
  const candidate = { id, ...Object.fromEntries(names.map((name, index) => [name, values[index]])) };
  const parsed = indicatorParamsSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** Up to 5 SMA lines may be active at once; every other indicator at most once. */
export function canAddIndicator(accepted: readonly IndicatorParams[], id: IndicatorId): boolean {
  const sameId = accepted.filter((item) => item.id === id).length;
  return sameId < (id === "sma" ? MAX_SMA_LINES : MAX_PER_OTHER_ID);
}

export function parseInd(raw: string | undefined): IndicatorParams[] {
  const accepted: IndicatorParams[] = [];
  for (const entry of (raw ?? "").split(",")) {
    const parsed = parseEntry(entry);
    if (parsed && canAddIndicator(accepted, parsed.id)) accepted.push(parsed);
  }
  return accepted;
}

function formatEntry(params: IndicatorParams): string {
  const names = PARAM_NAMES.get(params.id) ?? [];
  const values = names.map((name) => String(params[name as keyof typeof params]));
  return [params.id, ...values].join(":");
}

export function formatInd(list: readonly IndicatorParams[]): string {
  return list.map(formatEntry).join(",");
}

/** Visible bars plus the history each indicator needs to match its full-history value (BR-24). */
export function barsLimit(list: readonly IndicatorParams[]): number {
  const maxHistory = Math.max(0, ...list.map(historyBars));
  return Math.min(MAX_BARS_LIMIT, BASE_VISIBLE_BARS + maxHistory);
}
