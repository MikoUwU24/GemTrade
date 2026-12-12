import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from "lucide-react";
import { useCallback } from "react";
import type { BoardColumnId } from "@gemtrade/contracts";
import { BOARD_COLUMN_META } from "./board-columns";
import type { BoardSort, SortKey } from "./board-sort";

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
  readonly columns: readonly BoardColumnId[];
  readonly sort: BoardSort | null;
  readonly onSort: ((key: SortKey) => void) | undefined;
}

export function BoardTableHead({ columns, sort, onSort }: BoardTableHeadProperties) {
  return (
    <thead className="sticky top-0 z-20 bg-panel text-right text-xs whitespace-nowrap text-muted-foreground shadow-[0_1px_0_var(--border)]">
      <tr>
        {columns.map((id) => {
          const { label, sortKey, align } = BOARD_COLUMN_META[id];
          return sortKey && onSort ? (
            <SortHeader
              key={id}
              label={label}
              sortKey={sortKey}
              direction={sort?.key === sortKey ? sort.direction : undefined}
              onSort={onSort}
            />
          ) : (
            <th key={id} className={`p-2 font-semibold ${align === "center" ? "text-center" : ""}`}>
              {label}
            </th>
          );
        })}
      </tr>
    </thead>
  );
}
