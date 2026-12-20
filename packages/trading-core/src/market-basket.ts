import { percentChange } from "./market-stats.js";

/** One basket symbol with the figures of its session (BR-201); all null when no price is stored. */
export interface BasketRow {
  readonly symbol: string;
  readonly sector: string | null;
  readonly price: number | null;
  readonly previousClose: number | null;
  readonly tradedValueMinor: number | null;
  readonly limit: "up" | "down" | null;
}

const UNKNOWN_SECTOR = "Khác";

export function changePctOf(row: Pick<BasketRow, "price" | "previousClose">): number | null {
  return row.price === null ? null : percentChange(row.price, row.previousClose);
}

/** Advancers and decliners; a symbol without a price or previous close is not counted (BR-206). */
export function breadth(
  rows: readonly BasketRow[],
  input: { readonly withLimits: boolean },
): {
  readonly up: number;
  readonly down: number;
  readonly unchanged: number;
  readonly limitUp: number | null;
  readonly limitDown: number | null;
} {
  const directions = rows.flatMap((row) =>
    row.price === null || row.previousClose === null ? [] : [Math.sign(row.price - row.previousClose)],
  );
  const countDirection = (sign: number) => directions.filter((direction) => direction === sign).length;
  const countLimit = (limit: "up" | "down") =>
    input.withLimits ? rows.filter((row) => row.limit === limit).length : null;
  return {
    up: countDirection(1),
    down: countDirection(-1),
    unchanged: countDirection(0),
    limitUp: countLimit("up"),
    limitDown: countLimit("down"),
  };
}

function bySymbol(first: BasketRow, second: BasketRow): number {
  return first.symbol < second.symbol ? -1 : 1;
}

function byTradedValue(first: BasketRow, second: BasketRow): number {
  return (second.tradedValueMinor ?? 0) - (first.tradedValueMinor ?? 0) || bySymbol(first, second);
}

/** Gainers and losers above the market's liquidity floor (BR-202), and the most traded symbols. */
export function topMovers<Row extends BasketRow>(
  rows: readonly Row[],
  input: { readonly minValueMinor: number; readonly count: number },
): { readonly gainers: Row[]; readonly losers: Row[]; readonly value: Row[] } {
  const { minValueMinor, count } = input;
  const liquid = rows.flatMap((row) => {
    const changePct = changePctOf(row);
    return changePct !== null && (row.tradedValueMinor ?? 0) >= minValueMinor ? [{ row, changePct }] : [];
  });
  const ranked = (sign: number) =>
    liquid
      .filter((entry) => entry.changePct * sign > 0)
      .sort((first, second) => (second.changePct - first.changePct) * sign || bySymbol(first.row, second.row))
      .slice(0, count)
      .map((entry) => entry.row);
  return {
    gainers: ranked(1),
    losers: ranked(-1),
    value: rows.filter((row) => row.price !== null).sort(byTradedValue).slice(0, count),
  };
}

export interface SectorCell<Row extends BasketRow> {
  readonly sector: string;
  readonly tradedValueMinor: number;
  readonly rows: Row[];
}

/** Traded symbols grouped by sector, sized by traded value and not market cap (BR-203, BR-206). */
export function sectorHeatmap<Row extends BasketRow>(rows: readonly Row[]): SectorCell<Row>[] {
  const bySector = new Map<string, Row[]>();
  for (const row of rows) {
    if (row.price === null || (row.tradedValueMinor ?? 0) <= 0) continue;
    const sector = row.sector ?? UNKNOWN_SECTOR;
    bySector.set(sector, [...(bySector.get(sector) ?? []), row]);
  }
  return [...bySector]
    .map(([sector, members]) => ({
      sector,
      tradedValueMinor: members.reduce((sum, row) => sum + (row.tradedValueMinor ?? 0), 0),
      rows: members.sort(byTradedValue),
    }))
    .sort((first, second) => second.tradedValueMinor - first.tradedValueMinor);
}
