import type { Quote } from "@gemtrade/contracts";
import { getCoreRowModel, useLegacyTable, type LegacyColumnDef } from "@tanstack/react-table/legacy";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useEffect, useMemo, useRef } from "react";

import { createPriceFormatter, formatNumber } from "../../lib/format-number";
import { useRealtime } from "../../realtime/RealtimeProvider";
import { quoteChannelFor, useQuote } from "../../realtime/use-quote";
import { visibleWindow } from "./board-filters";
import { priceColor, priceColorClass } from "./price-color";
import { QuoteCell } from "./QuoteCell";

const ROW_HEIGHT = 36;
const OVERSCAN = 10;
const FALLBACK_END_INDEX = 25;
const DECIMAL_BASE = 10;
const LEVEL_ONE = 0;
const LEVEL_TWO = 1;
const LEVEL_THREE = 2;
const PERCENT_FORMAT = new Intl.NumberFormat("vi-VN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export interface BoardTableProperties {
  readonly symbols: readonly string[];
  readonly priceScaleOf?: (symbol: string) => number;
  readonly visibleRange?: readonly [number, number];
}

interface RowSymbol {
  readonly symbol: string;
}

const TABLE_COLUMNS: readonly LegacyColumnDef<RowSymbol>[] = [{ accessorKey: "symbol", header: "Mã" }];

function formatPriceValue(value: number, scale: number, formatPrice: (px: number) => string): string {
  if (value <= 0) return "—";
  return formatPrice(value / DECIMAL_BASE ** scale);
}

function formatLevel(
  levels: readonly (readonly [number, number])[] | undefined,
  index: number,
  formatPx: (px: number) => string,
): string {
  const tuple = levels?.[index];
  if (!tuple || tuple[0] <= 0) return "—";
  return `${formatPx(tuple[0])} (${formatNumber(tuple[1])})`;
}

interface FormattedQuoteRow {
  readonly ceil: string;
  readonly floor: string;
  readonly ref: string;
  readonly px: number;
  readonly formattedPx: string;
  readonly colorClass: string;
  readonly change: string;
  readonly changePct: string;
  readonly volume: string;
  readonly high: string;
  readonly low: string;
  readonly bid: readonly [string, string, string];
  readonly ask: readonly [string, string, string];
}

function formatSignedChange(
  quote: Quote | undefined,
  priceScale: number,
  formatPrice: (px: number) => string,
): { readonly change: string; readonly changePct: string } {
  if (!quote || quote.px <= 0) return { change: "—", changePct: "—" };
  const prefix = quote.chg > 0 ? "+" : "";
  return {
    change: `${prefix}${formatPrice(quote.chg / DECIMAL_BASE ** priceScale)}`,
    changePct: `${prefix}${PERCENT_FORMAT.format(quote.chgPct)}%`,
  };
}

function formatLevels(
  levels: readonly (readonly [number, number])[] | undefined,
  formatPx: (px: number) => string,
): readonly [string, string, string] {
  return [
    formatLevel(levels, LEVEL_ONE, formatPx),
    formatLevel(levels, LEVEL_TWO, formatPx),
    formatLevel(levels, LEVEL_THREE, formatPx),
  ];
}

function readLimits(quote: Quote | undefined) {
  return { ref: quote?.ref ?? 0, ceil: quote?.ceil ?? 0, floor: quote?.floor ?? 0 };
}

function buildFormattedQuote(quote: Quote | undefined, priceScale: number, formatPrice: (px: number) => string): FormattedQuoteRow {
  const formatPx = (value: number) => formatPriceValue(value, priceScale, formatPrice);
  const limits = readLimits(quote);
  const px = quote?.px ?? 0;
  const colorClass = priceColorClass(priceColor(px, limits));
  const { change, changePct } = formatSignedChange(quote, priceScale, formatPrice);
  return {
    ceil: formatPx(limits.ceil),
    floor: formatPx(limits.floor),
    ref: formatPx(limits.ref),
    px,
    formattedPx: formatPx(px),
    colorClass,
    change,
    changePct,
    volume: quote ? formatNumber(quote.vol) : "—",
    high: formatPx(quote?.high ?? 0),
    low: formatPx(quote?.low ?? 0),
    bid: formatLevels(quote?.bid, formatPx),
    ask: formatLevels(quote?.ask, formatPx),
  };
}

function BoardRow({ symbol, priceScale }: { readonly symbol: string; readonly priceScale: number }) {
  const quote = useQuote(symbol, { subscribe: false });
  const formatPrice = useMemo(() => createPriceFormatter(priceScale), [priceScale]);
  const view = buildFormattedQuote(quote, priceScale, formatPrice);

  return (
    <tr data-symbol={symbol} className="border-b text-right text-xs tabular-nums">
      <td className="p-2 text-left font-semibold">
        <a href={`/symbol/${encodeURIComponent(symbol)}`} className="hover:underline">
          {symbol}
        </a>
      </td>
      <td className="p-2 text-purple-600">{view.ceil}</td>
      <td className="p-2 text-cyan-600">{view.floor}</td>
      <td className="p-2 text-yellow-500">{view.ref}</td>
      <td className="p-2 font-medium">
        <QuoteCell value={view.px} formatted={view.formattedPx} colorClass={view.colorClass} />
      </td>
      <td className={`p-2 ${view.colorClass}`}>{view.change}</td>
      <td className={`p-2 ${view.colorClass}`}>{view.changePct}</td>
      <td className="p-2">{view.volume}</td>
      <td className="p-2">{view.bid[LEVEL_THREE]}</td>
      <td className="p-2">{view.bid[LEVEL_TWO]}</td>
      <td className="p-2">{view.bid[LEVEL_ONE]}</td>
      <td className="p-2">{view.ask[LEVEL_ONE]}</td>
      <td className="p-2">{view.ask[LEVEL_TWO]}</td>
      <td className="p-2">{view.ask[LEVEL_THREE]}</td>
      <td className="p-2">{view.high}</td>
      <td className="p-2">{view.low}</td>
    </tr>
  );
}

const HEADER_LABELS = [
  "Trần",
  "Sàn",
  "TC",
  "Khớp",
  "+/−",
  "%",
  "Tổng KL",
  "Mua 3",
  "Mua 2",
  "Mua 1",
  "Bán 1",
  "Bán 2",
  "Bán 3",
  "Cao",
  "Thấp",
] as const;

function BoardTableHead() {
  return (
    <thead className="sticky top-0 bg-background text-right text-xs text-muted-foreground">
      <tr className="border-b">
        <th className="p-2 text-left">Mã</th>
        {HEADER_LABELS.map((label) => (
          <th key={label} className="p-2">
            {label}
          </th>
        ))}
      </tr>
    </thead>
  );
}

const defaultPriceScaleOf = (): number => 0;

function computeSpacerHeights(
  virtualItems: readonly { readonly start: number; readonly end: number }[],
  totalSize: number,
  fallbackWindow: { readonly from: number; readonly to: number; readonly totalRows: number },
): { readonly topHeight: number; readonly bottomHeight: number } {
  if (virtualItems.length > 0) {
    const first = virtualItems[0];
    const last = virtualItems.at(-1);
    return {
      topHeight: first?.start ?? 0,
      bottomHeight: Math.max(0, totalSize - (last?.end ?? 0)),
    };
  }
  const topHeight = Math.max(0, fallbackWindow.from) * ROW_HEIGHT;
  const remainingRows = Math.max(0, fallbackWindow.totalRows - 1 - fallbackWindow.to);
  return { topHeight, bottomHeight: remainingRows * ROW_HEIGHT };
}

function BoardTableView({ symbols, priceScaleOf = defaultPriceScaleOf, visibleRange }: BoardTableProperties) {
  const { client } = useRealtime();
  const scrollReference = useRef<HTMLDivElement | null>(null);
  const data = useMemo(() => symbols.map((symbol) => ({ symbol })), [symbols]);
  const table = useLegacyTable({ data, columns: TABLE_COLUMNS, getCoreRowModel: getCoreRowModel() });
  const { rows } = table.getRowModel();

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollReference.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: OVERSCAN,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const startIndex = visibleRange?.[0] ?? virtualItems[0]?.index ?? 0;
  const endIndex =
    visibleRange?.[1] ?? virtualItems.at(-1)?.index ?? Math.min(rows.length - 1, FALLBACK_END_INDEX);
  const [windowFrom, windowTo] = visibleWindow(startIndex, endIndex, rows.length);

  useEffect(() => {
    if (!client || windowTo < windowFrom) return;
    const channels = symbols.slice(windowFrom, windowTo + 1).map((symbol) => quoteChannelFor(symbol));
    return client.subscribe(channels);
  }, [client, symbols, windowFrom, windowTo]);

  const renderedRows =
    virtualItems.length > 0
      ? virtualItems.map((item) => rows[item.index]).filter((row): row is (typeof rows)[number] => row !== undefined)
      : rows.slice(windowFrom, windowTo + 1);
  const { topHeight, bottomHeight } = computeSpacerHeights(virtualItems, virtualizer.getTotalSize(), {
    from: windowFrom,
    to: windowTo,
    totalRows: rows.length,
  });

  return (
    <div ref={scrollReference} className="max-h-[75vh] overflow-auto rounded border">
      <table className="w-full border-collapse">
        <BoardTableHead />
        <tbody>
          {topHeight > 0 && <tr data-spacer="top" aria-hidden style={{ height: topHeight }} />}
          {renderedRows.map((row) => (
            <BoardRow
              key={row.original.symbol}
              symbol={row.original.symbol}
              priceScale={priceScaleOf(row.original.symbol)}
            />
          ))}
          {bottomHeight > 0 && <tr data-spacer="bottom" aria-hidden style={{ height: bottomHeight }} />}
        </tbody>
      </table>
    </div>
  );
}

export const BoardTable = memo(BoardTableView);
