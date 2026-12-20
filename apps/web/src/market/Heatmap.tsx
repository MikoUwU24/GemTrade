import type { Quote } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useMemo, useRef } from "react";
import { priceColor, priceColorVariable, type PriceColor } from "../pages/board/price-color";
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

interface HeatmapTileLinkProperties {
  readonly tile: TreemapTile;
  readonly code: string;
  readonly label: string;
  readonly changeText: string;
  readonly color: PriceColor;
  readonly changePercent: number;
}

/** One coloured rectangle linking to its symbol: the stronger the move, the stronger the colour. */
export function HeatmapTileLink({ tile, code, label, changeText, color, changePercent }: HeatmapTileLinkProperties) {
  const strength = Math.min(MAX_MIX_PERCENT, BASE_MIX_PERCENT + Math.abs(changePercent) * MIX_PER_PERCENT);
  const background = `color-mix(in oklab, ${priceColorVariable(color)} ${strength}%, var(--panel))`;
  const style = useMemo(
    () => ({ left: tile.left, top: tile.top, width: tile.width, height: tile.height, "--tile": background }),
    [tile, background],
  );
  const linkParameters = useMemo(() => ({ symbol: tile.key }), [tile.key]);
  const hasLabel = tile.width >= MIN_LABEL_WIDTH && tile.height >= MIN_LABEL_HEIGHT;
  const hasDetail = hasLabel && tile.height >= MIN_DETAIL_HEIGHT;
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
        {hasLabel && <span className={`ticker leading-tight ${tile.width >= LARGE_TILE_WIDTH ? "text-lg" : "text-xs"}`}>{code}</span>}
        {hasDetail && <span className="figures text-xs leading-tight">{changeText}</span>}
      </span>
    </Link>
  );
}

interface HeatmapTileProperties {
  readonly tile: TreemapTile;
  readonly quote: Quote;
  readonly priceScale: number;
}

export function HeatmapTile({ tile, quote, priceScale }: HeatmapTileProperties) {
  const texts = quoteTexts(quote, priceScale);
  return (
    <HeatmapTileLink
      tile={tile}
      code={tile.key}
      label={`${tile.key}: ${texts.price}, ${texts.changePercent}, giá trị khoảng ${formatCompact(tradedValue(quote))} đ`}
      changeText={texts.changePercent}
      color={priceColor(quote.px, quote)}
      changePercent={quote.chgPct}
    />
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
