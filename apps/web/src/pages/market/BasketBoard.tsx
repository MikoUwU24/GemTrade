import type { InternationalMarket, MarketBoardQuery, MarketPageRow } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useState, type ChangeEvent } from "react";
import { displaySymbolRoot } from "../../international/exchange-label";
import { FreshnessTag } from "../../international/FreshnessBadge";
import { marketRowTexts, rowColor } from "../../international/market-row";
import { BOARD_SECTION_ID } from "../../market/MarketSelector";
import { priceColorClass } from "../board/price-color";
import { useMarketBoard } from "./use-market-page";

type Sort = MarketBoardQuery["sort"];

const FIRST_QUERY: MarketBoardQuery = { sort: "symbol", dir: "asc", page: 1 };
const COLUMNS: readonly { readonly label: string; readonly sort?: Sort }[] = [
  { label: "Mã", sort: "symbol" },
  { label: "Tên" },
  { label: "Giá" },
  { label: "+/-" },
  { label: "%", sort: "changePct" },
  { label: "Khối lượng", sort: "volume" },
  { label: "Giá trị GD", sort: "tradedValue" },
  { label: "Dữ liệu" },
];
const TEXT_COLUMNS = 2;
const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;
const ALL_SECTORS = "";

/** A new column starts with its largest figure; symbols start at A. The same column flips. */
function nextSort(query: MarketBoardQuery, sort: Sort): MarketBoardQuery {
  const firstDirection = sort === "symbol" ? "asc" : "desc";
  const flipped = query.dir === "asc" ? "desc" : "asc";
  return { ...query, sort, dir: query.sort === sort ? flipped : firstDirection, page: 1 };
}

function SortButton({ label, sort, onSort }: { readonly label: string; readonly sort: Sort; readonly onSort: (sort: Sort) => void }) {
  const handleClick = useCallback(() => onSort(sort), [onSort, sort]);
  return <button type="button" onClick={handleClick} className="font-semibold hover:text-foreground hover:underline">{label}</button>;
}

function BoardHead({ query, onSort }: { readonly query: MarketBoardQuery; readonly onSort: (sort: Sort) => void }) {
  return (
    <thead className="text-xs text-muted-foreground">
      <tr>
        {COLUMNS.map(({ label, sort }, index) => (
          <th key={label} scope="col" aria-sort={sort === query.sort ? ARIA_SORT[query.dir] : undefined} className={`px-2 py-1.5 ${index < TEXT_COLUMNS ? "text-left" : "text-right"}`}>
            {sort === undefined ? label : <SortButton label={label} sort={sort} onSort={onSort} />}
          </th>
        ))}
      </tr>
    </thead>
  );
}

function BoardRow({ row, market }: { readonly row: MarketPageRow; readonly market: InternationalMarket }) {
  const texts = marketRowTexts(row, market);
  const colorClass = priceColorClass(rowColor(row));
  return (
    <tr className="border-t hover:bg-accent">
      <th scope="row" className="px-2 py-1.5 text-left">
        <Link to="/symbol/$symbol" params={{ symbol: row.symbol }} className="ticker hover:underline">{displaySymbolRoot(row.symbol)}</Link>
      </th>
      <td className="max-w-56 truncate px-2 py-1.5">{row.name}</td>
      {row.price === null ? (
        <td colSpan={COLUMNS.length - TEXT_COLUMNS} className="px-2 py-1.5 text-right text-muted-foreground">Chưa có dữ liệu giá</td>
      ) : (
        <>
          <td className={`px-2 py-1.5 text-right ${colorClass}`}>{texts.price}</td>
          <td className={`px-2 py-1.5 text-right ${colorClass}`}>{texts.change}</td>
          <td className={`px-2 py-1.5 text-right font-semibold ${colorClass}`}>{texts.changePercent}</td>
          <td className="px-2 py-1.5 text-right">{texts.volume}</td>
          <td className="px-2 py-1.5 text-right">{texts.tradedValue}</td>
          <td className="px-2 py-1.5 text-right">{row.freshness !== null && <FreshnessTag freshness={row.freshness} />}</td>
        </>
      )}
    </tr>
  );
}

interface PagerProperties {
  readonly page: number;
  readonly pageCount: number;
  readonly onPage: (page: number) => void;
}

function Pager({ page, pageCount, onPage }: PagerProperties) {
  const showPrevious = useCallback(() => onPage(page - 1), [onPage, page]);
  const showNext = useCallback(() => onPage(page + 1), [onPage, page]);
  if (pageCount <= 1) return null;
  const buttonClass = "rounded-md border px-2 py-1 disabled:opacity-50";
  return (
    <nav aria-label="Phân trang" className="flex items-center justify-end gap-3 border-t p-2 text-sm">
      <button type="button" disabled={page <= 1} onClick={showPrevious} className={buttonClass}>Trang trước</button>
      <span>Trang {page}/{pageCount}</span>
      <button type="button" disabled={page >= pageCount} onClick={showNext} className={buttonClass}>Trang sau</button>
    </nav>
  );
}

function SectorSelect(props: { readonly sectors: readonly string[]; readonly value: string; readonly onChange: (sector: string) => void }) {
  const { onChange } = props;
  const handleChange = useCallback((event: ChangeEvent<HTMLSelectElement>) => onChange(event.target.value), [onChange]);
  return (
    <select aria-label="Lọc theo ngành" value={props.value} onChange={handleChange} className="rounded-md border bg-background px-2 py-1 text-sm">
      <option value={ALL_SECTORS}>Tất cả ngành</option>
      {props.sectors.map((sector) => <option key={sector} value={sector}>{sector}</option>)}
    </select>
  );
}

/** Every symbol of the market's basket: sorted, filtered and paged by the server. */
export function BasketBoard({ market, inSession }: { readonly market: InternationalMarket; readonly inSession: boolean }) {
  const [query, setQuery] = useState(FIRST_QUERY);
  const { data, error } = useMarketBoard({ market, query, inSession });
  const handleSort = useCallback((sort: Sort) => setQuery((previous) => nextSort(previous, sort)), []);
  const handlePage = useCallback((page: number) => setQuery((previous) => ({ ...previous, page })), []);
  const handleSector = useCallback(
    (sector: string) => setQuery((previous) => ({ ...previous, sector: sector === ALL_SECTORS ? undefined : sector, page: 1 })),
    [],
  );
  return (
    <section id={BOARD_SECTION_ID} aria-label="Bảng giá" className="panel min-w-0 scroll-mt-3">
      <div className="flex flex-wrap items-center gap-3 border-b px-3 py-2">
        <h2 className="font-semibold">Bảng giá</h2>
        {data && <span className="text-xs text-muted-foreground">{data.total} mã</span>}
        <div className="ml-auto"><SectorSelect sectors={data?.sectors ?? []} value={query.sector ?? ALL_SECTORS} onChange={handleSector} /></div>
      </div>
      {error && <p role="alert" className="p-3 text-sm text-destructive">Không tải được bảng giá, vui lòng thử lại sau.</p>}
      <div className="overflow-x-auto">
        <table className="figures w-full text-sm">
          <BoardHead query={query} onSort={handleSort} />
          <tbody>{(data?.rows ?? []).map((row) => <BoardRow key={row.symbol} row={row} market={market} />)}</tbody>
        </table>
      </div>
      <Pager page={query.page} pageCount={data?.pageCount ?? 1} onPage={handlePage} />
    </section>
  );
}
