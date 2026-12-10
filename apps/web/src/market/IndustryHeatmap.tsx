import type { Quote } from "@gemtrade/contracts";
import { useMemo, useRef } from "react";
import { HEATMAP_FULL_HEIGHT, HeatmapTile } from "./Heatmap";
import { industryTreemap, type SymbolMeta } from "./industry-treemap";
import { useElementSize } from "./use-element-size";

interface IndustryHeatmapProperties {
  readonly quotes: readonly Quote[];
  readonly meta: ReadonlyMap<string, SymbolMeta>;
  readonly priceScaleOf: (symbol: string) => number;
}

/** F-22 heatmap: tiles sized by market cap, grouped by industry (R7). */
export function IndustryHeatmap({ quotes, meta, priceScaleOf }: IndustryHeatmapProperties) {
  const container = useRef<HTMLDivElement>(null);
  const size = useElementSize(container);
  const bySymbol = useMemo(() => new Map(quotes.map((quote) => [quote.sym, quote])), [quotes]);
  const layout = useMemo(() => industryTreemap({ quotes, meta, priceScaleOf, size }), [quotes, meta, priceScaleOf, size]);
  return (
    <div ref={container} className={`relative w-full ${HEATMAP_FULL_HEIGHT}`}>
      {layout.groups.map((group) => (
        <div
          key={group.name}
          className="absolute border border-background"
          style={{ left: group.left, top: group.top, width: group.width, height: group.height }}
        >
          <span className="block truncate px-1 text-[11px] font-semibold text-muted-foreground">{group.name}</span>
        </div>
      ))}
      {layout.tiles.map((tile) => {
        const quote = bySymbol.get(tile.key);
        return quote ? <HeatmapTile key={tile.key} tile={tile} quote={quote} priceScale={priceScaleOf(tile.key)} /> : null;
      })}
    </div>
  );
}
