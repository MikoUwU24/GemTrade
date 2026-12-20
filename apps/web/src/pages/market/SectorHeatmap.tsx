import type { InternationalMarket, MarketOverviewResponse } from "@gemtrade/contracts";
import { useMemo, useRef } from "react";
import { displaySymbolRoot } from "../../international/exchange-label";
import { marketRowTexts, rowColor } from "../../international/market-row";
import { HEATMAP_FULL_HEIGHT, HeatmapTileLink } from "../../market/Heatmap";
import { HeatmapGroups } from "../../market/HeatmapGroups";
import { groupedTreemap } from "../../market/industry-treemap";
import { useElementSize } from "../../market/use-element-size";

interface SectorHeatmapProperties {
  readonly market: InternationalMarket;
  readonly sectors: MarketOverviewResponse["heatmap"];
}

/** BR-203: there is no market cap for international symbols, so traded value sizes the tiles. */
export function SectorHeatmap({ market, sectors }: SectorHeatmapProperties) {
  const container = useRef<HTMLDivElement>(null);
  const size = useElementSize(container);
  const bySymbol = useMemo(() => new Map(sectors.flatMap(({ rows }) => rows).map((row) => [row.symbol, row])), [sectors]);
  const layout = useMemo(() => {
    const members = new Map(
      sectors.map(({ sector, rows }) => [sector, rows.map((row) => ({ key: row.symbol, weight: row.tradedValueMinor ?? 0 }))]),
    );
    return groupedTreemap(members, size);
  }, [sectors, size]);
  return (
    <section aria-label="Bản đồ nhiệt" className="panel min-w-0">
      <div className="p-1">
        <div ref={container} className={`relative w-full ${HEATMAP_FULL_HEIGHT}`}>
          <HeatmapGroups groups={layout.groups} />
          {layout.tiles.map((tile) => {
            const row = bySymbol.get(tile.key);
            if (row === undefined) return null;
            const texts = marketRowTexts(row, market);
            return (
              <HeatmapTileLink
                key={tile.key}
                tile={tile}
                code={displaySymbolRoot(tile.key)}
                label={`${tile.key}: ${texts.price}, ${texts.changePercent}, giá trị ${texts.tradedValue}`}
                changeText={texts.changePercent}
                color={rowColor(row)}
                changePercent={row.changePct ?? 0}
              />
            );
          })}
        </div>
      </div>
      <p className="px-3 pb-2 text-xs text-muted-foreground">Kích thước theo giá trị giao dịch. Bấm một mã để mở trang mã.</p>
    </section>
  );
}
