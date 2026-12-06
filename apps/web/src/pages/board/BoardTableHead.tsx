import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from "lucide-react";
import { useCallback } from "react";
import type { BoardSort, SortKey } from "./board-sort";

interface HeaderColumn {
  readonly label: string;
  readonly sortKey?: SortKey;
}

const BAND_LABEL = "Biên độ";
const COLUMNS: readonly HeaderColumn[] = [
  { label: "Mã", sortKey: "symbol" },
  { label: "Trần" },
  { label: "Sàn" },
  { label: "TC" },
  { label: "Khớp", sortKey: "price" },
  { label: BAND_LABEL },
  { label: "+/−", sortKey: "change" },
  { label: "%", sortKey: "percent" },
  { label: "Tổng KL", sortKey: "volume" },
  { label: "Mua 3" },
  { label: "Mua 2" },
  { label: "Mua 1" },
  { label: "Bán 1" },
  { label: "Bán 2" },
  { label: "Bán 3" },
  { label: "Cao" },
  { label: "Thấp" },
];

const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

interface SortHeaderProperties {
  readonly label: string;
  readonly sortKey: SortKey;
  readonly direction: BoardSort["direction"] | undefined;
  readonly onSort: (key: SortKey) => void;
}

function SortHeader({ label, sortKey, direction, onSort }: SortHeaderProperties) {
  const handleClick = useCallback(() => onSort(sortKey), [onSort, sortKey]);
  return (
    <th aria-sort={direction ? ARIA_SORT[direction] : "none"} className="p-0 first:sticky first:left-0 first:bg-panel first:text-left">
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center gap-1 p-2 font-semibold hover:text-foreground ${direction ? "text-foreground" : ""}`}
      >
        {label}
        {direction === undefined && <ChevronsUpDownIcon aria-hidden className="size-3 opacity-50" />}
        {direction === "asc" && <ArrowUpIcon aria-hidden className="size-3" />}
        {direction === "desc" && <ArrowDownIcon aria-hidden className="size-3" />}
      </button>
    </th>
  );
}

interface BoardTableHeadProperties {
  readonly sort: BoardSort | null;
  readonly onSort: ((key: SortKey) => void) | undefined;
}

export function BoardTableHead({ sort, onSort }: BoardTableHeadProperties) {
  return (
    <thead className="sticky top-0 z-20 bg-panel text-right text-xs whitespace-nowrap text-muted-foreground shadow-[0_1px_0_var(--border)]">
      <tr>
        {COLUMNS.map(({ label, sortKey }) =>
          sortKey && onSort ? (
            <SortHeader
              key={label}
              label={label}
              sortKey={sortKey}
              direction={sort?.key === sortKey ? sort.direction : undefined}
              onSort={onSort}
            />
          ) : (
            <th key={label} className={`p-2 font-semibold ${label === BAND_LABEL ? "text-center" : ""}`}>
              {label}
            </th>
          ),
        )}
      </tr>
    </thead>
  );
}
