import type { BoardColumnId, Quote } from "@gemtrade/contracts";
import { getCoreRowModel, useLegacyTable, type LegacyColumnDef } from "@tanstack/react-table/legacy";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, type MouseEvent, type ReactNode } from "react";

import { formatVndCompact } from "../../foreign/format-vnd-compact";
import { LimitRail } from "../../market/LimitRail";
import { createPriceFormatter, formatNumber } from "../../lib/format-number";
import { useRealtime } from "../../realtime/RealtimeProvider";
import { quoteChannelFor, useQuote } from "../../realtime/use-quote";
import { ALL_BOARD_COLUMNS } from "./board-columns";
import type { BoardSort, SortKey } from "./board-sort";
import { BoardTableHead } from "./BoardTableHead";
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
  readonly sort?: BoardSort | null;
  readonly onSort?: (key: SortKey) => void;
  readonly selectedSymbol?: string | null;
  readonly onSelect?: (symbol: string) => void;
  /** Columns to draw, in order (F-28 settings); every column by default. */
  readonly columns?: readonly BoardColumnId[];
  /** Today's foreign net value (VND) per symbol; undefined shows "—" (F-23). */
  readonly foreignNetOf?: (symbol: string) => number | undefined;
  /** The symbols in the rendered window, so the page can fetch per-row data only for them. */
  readonly onWindowChange?: (symbols: readonly string[]) => void;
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

interface BoardRowProperties {
  readonly symbol: string;
  readonly priceScale: number;
  readonly isSelected: boolean;
  readonly onSelect: ((symbol: string) => void) | undefined;
  readonly columns: readonly BoardColumnId[];
  readonly foreignNet: number | undefined;
}

function foreignNetClass(net: number | undefined): string {
  if (net === undefined || net === 0) return "";
  return net > 0 ? "text-up" : "text-down";
}

function rowCells(input: { readonly symbol: string; readonly quote: Quote | undefined; readonly view: FormattedQuoteRow; readonly foreignNet: number | undefined }): Record<BoardColumnId, ReactNode> {
  const { symbol, quote, view, foreignNet } = input;
  return {
    symbol: (
      <td className="ticker sticky left-0 z-10 bg-panel px-2 text-left group-hover:bg-accent group-aria-selected:bg-accent">
        <a href={`/symbol/${encodeURIComponent(symbol)}`} className="hover:underline">
          {symbol}
        </a>
      </td>
    ),
    ceil: <td className="px-2 text-ceil">{view.ceil}</td>,
    floor: <td className="px-2 text-floor">{view.floor}</td>,
    ref: <td className="px-2 text-ref">{view.ref}</td>,
    price: (
      <td className="px-2 font-medium">
        <QuoteCell value={view.px} formatted={view.formattedPx} colorClass={view.colorClass} />
      </td>
    ),
    band: (
      <td className="px-2">
        <span className="block w-24">{quote && <LimitRail px={quote.px} limits={quote} />}</span>
      </td>
    ),
    change: <td className={`px-2 ${view.colorClass}`}>{view.change}</td>,
    percent: <td className={`px-2 ${view.colorClass}`}>{view.changePct}</td>,
    volume: <td className="px-2">{view.volume}</td>,
    bid3: <td className="px-2">{view.bid[LEVEL_THREE]}</td>,
    bid2: <td className="px-2">{view.bid[LEVEL_TWO]}</td>,
    bid1: <td className="px-2">{view.bid[LEVEL_ONE]}</td>,
    ask1: <td className="px-2">{view.ask[LEVEL_ONE]}</td>,
    ask2: <td className="px-2">{view.ask[LEVEL_TWO]}</td>,
    ask3: <td className="px-2">{view.ask[LEVEL_THREE]}</td>,
    high: <td className="px-2">{view.high}</td>,
    low: <td className="px-2">{view.low}</td>,
    foreignNet: (
      <td data-column="foreignNet" className={`px-2 ${foreignNetClass(foreignNet)}`}>
        {foreignNet === undefined ? "—" : formatVndCompact(foreignNet)}
      </td>
    ),
  };
}

function BoardRow({ symbol, priceScale, isSelected, onSelect, columns, foreignNet }: BoardRowProperties) {
  const quote = useQuote(symbol, { subscribe: false });
  const formatPrice = useMemo(() => createPriceFormatter(priceScale), [priceScale]);
  const view = buildFormattedQuote(quote, priceScale, formatPrice);
  const cells = rowCells({ symbol, quote, view, foreignNet });

  const handleClick = useCallback(
    (event: MouseEvent<HTMLTableRowElement>) => {
      const isLink = event.target instanceof Element && event.target.closest("a") !== null;
      if (!isLink) onSelect?.(symbol);
    },
    [onSelect, symbol],
  );

  return (
    <tr
      data-symbol={symbol}
      aria-selected={isSelected}
      onClick={handleClick}
      className="group figures h-9 cursor-pointer border-b text-right text-[13px] whitespace-nowrap hover:bg-accent aria-selected:bg-accent"
    >
      {columns.map((id) => <Fragment key={id}>{cells[id]}</Fragment>)}
    </tr>
  );
}

/** Rows only re-render on their own quote or prop change, not on every scroll step of the table. */
const MemoBoardRow = memo(BoardRow);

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

function useVirtualRows(
  symbols: readonly string[],
  window: { readonly visibleRange: readonly [number, number] | undefined; readonly onWindowChange: ((symbols: readonly string[]) => void) | undefined },
) {
  const { visibleRange, onWindowChange } = window;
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

  useEffect(() => {
    onWindowChange?.(windowTo < windowFrom ? [] : symbols.slice(windowFrom, windowTo + 1));
  }, [onWindowChange, symbols, windowFrom, windowTo]);

  const renderedRows =
    virtualItems.length > 0
      ? virtualItems.map((item) => rows[item.index]).filter((row): row is (typeof rows)[number] => row !== undefined)
      : rows.slice(windowFrom, windowTo + 1);
  const { topHeight, bottomHeight } = computeSpacerHeights(virtualItems, virtualizer.getTotalSize(), {
    from: windowFrom,
    to: windowTo,
    totalRows: rows.length,
  });

  return { scrollReference, renderedRows, topHeight, bottomHeight };
}

function BoardTableView({
  symbols,
  priceScaleOf = defaultPriceScaleOf,
  visibleRange,
  sort = null,
  onSort,
  selectedSymbol = null,
  onSelect,
  columns = ALL_BOARD_COLUMNS,
  foreignNetOf,
  onWindowChange,
}: BoardTableProperties) {
  const { scrollReference, renderedRows, topHeight, bottomHeight } = useVirtualRows(symbols, { visibleRange, onWindowChange });

  return (
    <div ref={scrollReference} className="panel max-h-[calc(100vh-190px)] min-h-80 min-w-0 flex-1 overflow-auto">
      <table className="w-full border-collapse">
        <BoardTableHead columns={columns} sort={sort} onSort={onSort} />
        <tbody>
          {topHeight > 0 && <tr data-spacer="top" aria-hidden style={{ height: topHeight }} />}
          {renderedRows.map((row) => (
            <MemoBoardRow
              key={row.original.symbol}
              symbol={row.original.symbol}
              priceScale={priceScaleOf(row.original.symbol)}
              isSelected={row.original.symbol === selectedSymbol}
              onSelect={onSelect}
              columns={columns}
              foreignNet={foreignNetOf?.(row.original.symbol)}
            />
          ))}
          {bottomHeight > 0 && <tr data-spacer="bottom" aria-hidden style={{ height: bottomHeight }} />}
        </tbody>
      </table>
    </div>
  );
}

export const BoardTable = memo(BoardTableView);
