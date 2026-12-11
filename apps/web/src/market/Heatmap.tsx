import type { Quote } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useMemo, useRef } from "react";
import { priceColor, priceColorVariable } from "../pages/board/price-color";
import { formatCompact, quoteTexts, tradedValue } from "./format-quote";
import { layoutTreemap, type TreemapTile } from "./treemap";
import { useElementSize } from "./use-element-size";

const MAX_TILES = 60;
const MIN_LABEL_WIDTH = 34;
const MIN_LABEL_HEIGHT = 18;
const MIN_DETAIL_HEIGHT = 36;
const LARGE_TILE_WIDTH = 110;
const BASE_MIX_PERCENT = 18;
const MIX_PER_PERCENT = 7;
const MAX_MIX_PERCENT = 56;

export interface HeatmapTileProperties {
  readonly tile: TreemapTile;
  readonly quote: Quote;
  readonly priceScale: number;
}

function tileColor(quote: Quote): string {
  const strength = Math.min(MAX_MIX_PERCENT, BASE_MIX_PERCENT + Math.abs(quote.chgPct) * MIX_PER_PERCENT);
  return `color-mix(in oklab, ${priceColorVariable(priceColor(quote.px, quote))} ${strength}%, var(--panel))`;
}

export function HeatmapTile({ tile, quote, priceScale }: HeatmapTileProperties) {
  const texts = quoteTexts(quote, priceScale);
  const style = useMemo(
    () => ({ left: tile.left, top: tile.top, width: tile.width, height: tile.height, "--tile": tileColor(quote) }),
    [tile, quote],
  );
  const linkParameters = useMemo(() => ({ symbol: tile.key }), [tile.key]);
  const hasLabel = tile.width >= MIN_LABEL_WIDTH && tile.height >= MIN_LABEL_HEIGHT;
  const hasDetail = hasLabel && tile.height >= MIN_DETAIL_HEIGHT;
  const label = `${tile.key}: ${texts.price}, ${texts.changePercent}, giá trị khoảng ${formatCompact(tradedValue(quote))} đ`;
  return (
    <Link
      to="/symbol/$symbol"
      params={linkParameters}
      aria-label={label}
      title={label}
      className="absolute p-px hover:z-10 focus-visible:z-10"
      style={style}
    >
      <span className="flex size-full flex-col items-center justify-center overflow-hidden rounded-sm bg-(--tile) text-foreground hover:ring-2 hover:ring-foreground">
        {hasLabel && <span className={`ticker leading-tight ${tile.width >= LARGE_TILE_WIDTH ? "text-lg" : "text-xs"}`}>{tile.key}</span>}
        {hasDetail && <span className="figures text-xs leading-tight">{texts.changePercent}</span>}
      </span>
    </Link>
  );
}

interface HeatmapProperties {
  readonly quotes: readonly Quote[];
  readonly priceScaleOf: (symbol: string) => number;
  /** Height classes of the map; the default fills the viewport on large screens. */
  readonly heightClass?: string;
}

export const HEATMAP_FULL_HEIGHT = "h-[420px] lg:h-[calc(100vh-240px)] lg:min-h-[420px]";

/** Tile size is traded value, colour is the exchange state, colour strength is the size of the move. */
export function Heatmap({ quotes, priceScaleOf, heightClass = HEATMAP_FULL_HEIGHT }: HeatmapProperties) {
  const container = useRef<HTMLDivElement>(null);
  const size = useElementSize(container);
  const bySymbol = useMemo(() => new Map(quotes.map((quote) => [quote.sym, quote])), [quotes]);
  const tiles = useMemo(() => {
    const heaviest = quotes
      .map((quote) => ({ key: quote.sym, weight: tradedValue(quote) }))
      .sort((first, second) => second.weight - first.weight)
      .slice(0, MAX_TILES);
    return layoutTreemap(heaviest, size);
  }, [quotes, size]);
  return (
    <div ref={container} className={`relative w-full ${heightClass}`}>
      {tiles.map((tile) => {
        const quote = bySymbol.get(tile.key);
        return quote ? <HeatmapTile key={tile.key} tile={tile} quote={quote} priceScale={priceScaleOf(tile.key)} /> : null;
      })}
    </div>
  );
}
