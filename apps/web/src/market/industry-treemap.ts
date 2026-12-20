import type { Quote } from "@gemtrade/contracts";
import { tradedValue } from "./format-quote";
import { layoutTreemap, type TreemapItem, type TreemapTile } from "./treemap";

export const OTHER_INDUSTRY = "Khác";
/** Space kept at the top of each industry block for its name. */
export const GROUP_HEADER_PX = 18;
const DECIMAL_BASE = 10;

export interface SymbolMeta {
  readonly industry: string | null;
  readonly issueShares: number | null;
}

interface HeatmapGroup {
  readonly name: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface IndustryLayout {
  readonly groups: readonly HeatmapGroup[];
  readonly tiles: readonly TreemapTile[];
}

/** S12 R7: market cap = issue shares × price; without a company profile, traded value in "Khác". */
function heatmapWeight(quote: Quote, meta: SymbolMeta | undefined, priceScale: number): number {
  const price = quote.px / DECIMAL_BASE ** priceScale;
  if (meta?.issueShares != null && meta.industry != null) return meta.issueShares * price;
  return tradedValue(quote) / DECIMAL_BASE ** priceScale;
}

function groupOf(meta: SymbolMeta | undefined): string {
  return meta?.issueShares != null && meta.industry != null ? meta.industry : OTHER_INDUSTRY;
}

/** Two-level squarified treemap: industries by total weight, symbols inside each industry. */
export function industryTreemap(input: {
  readonly quotes: readonly Quote[];
  readonly meta: ReadonlyMap<string, SymbolMeta>;
  readonly priceScaleOf: (symbol: string) => number;
  readonly size: { readonly width: number; readonly height: number };
}): IndustryLayout {
  const members = new Map<string, { key: string; weight: number }[]>();
  for (const quote of input.quotes) {
    const meta = input.meta.get(quote.sym);
    const weight = heatmapWeight(quote, meta, input.priceScaleOf(quote.sym));
    if (weight <= 0) continue;
    const name = groupOf(meta);
    members.set(name, [...(members.get(name) ?? []), { key: quote.sym, weight }]);
  }
  return groupedTreemap(members, input.size);
}

/** Squarified treemap of groups, with the members of each group laid out inside it. */
export function groupedTreemap(
  members: ReadonlyMap<string, readonly TreemapItem[]>,
  size: { readonly width: number; readonly height: number },
): IndustryLayout {
  const totals = [...members].map(([name, items]) => ({ key: name, weight: items.reduce((sum, item) => sum + item.weight, 0) }));
  const groupRects = layoutTreemap(totals, size);
  const groups = groupRects.map((rect) => ({ name: rect.key, left: rect.left, top: rect.top, width: rect.width, height: rect.height }));
  const tiles = groupRects.flatMap((rect) => {
    const inner = { width: rect.width, height: Math.max(rect.height - GROUP_HEADER_PX, 0) };
    return layoutTreemap(members.get(rect.key) ?? [], inner).map((tile) => ({
      ...tile,
      left: tile.left + rect.left,
      top: tile.top + rect.top + GROUP_HEADER_PX,
    }));
  });
  return { groups, tiles };
}
