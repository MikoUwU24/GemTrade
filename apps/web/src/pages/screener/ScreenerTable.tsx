import type {
  ScreenerFieldId,
  ScreenerFieldInfo,
  ScreenQuery,
  ScreenResult,
  ScreenRow,
  ScreenSort,
} from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { flexRender } from "@tanstack/react-table";
import { getCoreRowModel, useLegacyTable, type LegacyColumnDef } from "@tanstack/react-table/legacy";
import { useCallback, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { DEFAULT_VISIBLE_COLUMNS, fieldLabel, formatScreenerCell } from "./screener-fields";

interface ScreenerTableProperties {
  readonly result: ScreenResult;
  readonly query: ScreenQuery;
  readonly fieldsById: ReadonlyMap<ScreenerFieldId, ScreenerFieldInfo>;
  readonly isFetching: boolean;
  readonly onSortChange: (sort: ScreenSort) => void;
  readonly onOffsetChange: (offset: number) => void;
}

function resolveDisplayColumns(query: ScreenQuery): ScreenerFieldId[] {
  const seen = new Set<ScreenerFieldId>(["exchange"]);
  const ordered: ScreenerFieldId[] = [];
  const add = (id: ScreenerFieldId) => {
    if (seen.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };
  for (const id of DEFAULT_VISIBLE_COLUMNS) add(id);
  for (const condition of query.conditions) add(condition.field);
  if (query.sort.field !== "symbol") add(query.sort.field);
  return ordered;
}

function nextSortFor(current: ScreenSort, field: ScreenSort["field"]): ScreenSort {
  if (current.field === field) {
    return { field, direction: current.direction === "desc" ? "asc" : "desc" };
  }
  return { field, direction: field === "symbol" ? "asc" : "desc" };
}

interface SortHeaderButtonProperties {
  readonly field: ScreenSort["field"];
  readonly label: string;
  readonly sort: ScreenSort;
  readonly alignRight: boolean;
  readonly onSortChange: (sort: ScreenSort) => void;
}

function SortHeaderButton({ field, label, sort, alignRight, onSortChange }: SortHeaderButtonProperties) {
  const handleClick = useCallback(() => onSortChange(nextSortFor(sort, field)), [field, onSortChange, sort]);
  const isActive = sort.field === field;
  const arrow = isActive ? (sort.direction === "asc" ? " ▲" : " ▼") : "";
  return (
    <button
      type="button"
      onClick={handleClick}
      className={`inline-flex items-center gap-1 font-medium hover:text-foreground ${alignRight ? "justify-end" : "justify-start"} ${isActive ? "text-foreground" : "text-muted-foreground"}`}
    >
      <span>{label}</span>
      {arrow && <span aria-hidden="true">{arrow}</span>}
    </button>
  );
}

function SymbolCell({ row }: { readonly row: ScreenRow }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Link to="/symbol/$symbol" params={{ symbol: row.symbol }} className="ticker hover:underline">
        {row.symbol}
      </Link>
      {row.priceSource === "live" && (
        <span title="Giá trực tiếp" aria-label="Giá trực tiếp" className="inline-block size-2 rounded-full bg-up" />
      )}
    </span>
  );
}

interface PaginationBarProperties {
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly rowCount: number;
  readonly onOffsetChange: (offset: number) => void;
}

function PaginationBar({ total, offset, limit, rowCount, onOffsetChange }: PaginationBarProperties) {
  const hasPrevious = offset > 0;
  const hasNext = offset + limit < total;
  const handlePrevious = useCallback(() => onOffsetChange(Math.max(0, offset - limit)), [limit, offset, onOffsetChange]);
  const handleNext = useCallback(() => onOffsetChange(offset + limit), [limit, offset, onOffsetChange]);
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + rowCount, total);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-xs text-muted-foreground">
      <span>
        Hiển thị {start}–{end} / {total} mã
      </span>
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block size-2 rounded-full bg-up" />
          <span>Giá trực tiếp</span>
        </span>
        <Button type="button" variant="outline" size="sm" disabled={!hasPrevious} onClick={handlePrevious}>
          Trang trước
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={!hasNext} onClick={handleNext}>
          Trang sau
        </Button>
      </div>
    </div>
  );
}

interface BuildColumnsInput {
  readonly displayColumns: readonly ScreenerFieldId[];
  readonly fieldsById: ReadonlyMap<ScreenerFieldId, ScreenerFieldInfo>;
  readonly sort: ScreenSort;
  readonly onSortChange: (sort: ScreenSort) => void;
}

function buildScreenerColumns({ displayColumns, fieldsById, sort, onSortChange }: BuildColumnsInput): LegacyColumnDef<ScreenRow>[] {
  const fixedColumns: LegacyColumnDef<ScreenRow>[] = [
    {
      id: "symbol",
      header: () => <SortHeaderButton field="symbol" label="Mã" sort={sort} alignRight={false} onSortChange={onSortChange} />,
      cell: ({ row }) => <SymbolCell row={row.original} />,
    },
    {
      id: "exchange",
      header: () => <span className="text-muted-foreground">Sàn</span>,
      cell: ({ row }) => <span>{row.original.exchange}</span>,
    },
  ];

  const dynamicColumns: LegacyColumnDef<ScreenRow>[] = displayColumns.map((fieldId) => {
    const info = fieldsById.get(fieldId);
    return {
      id: fieldId,
      header: () => <SortHeaderButton field={fieldId} label={fieldLabel(fieldId)} sort={sort} alignRight onSortChange={onSortChange} />,
      cell: ({ row }) => <span>{formatScreenerCell(info, row.original.values[fieldId])}</span>,
    };
  });

  return [...fixedColumns, ...dynamicColumns];
}

export function ScreenerTable({ result, query, fieldsById, isFetching, onSortChange, onOffsetChange }: ScreenerTableProperties) {
  const displayColumns = useMemo(() => resolveDisplayColumns(query), [query]);
  const columns = useMemo(
    () => buildScreenerColumns({ displayColumns, fieldsById, sort: query.sort, onSortChange }),
    [displayColumns, fieldsById, onSortChange, query.sort],
  );
  const table = useLegacyTable({ data: result.rows, columns, getCoreRowModel: getCoreRowModel(), manualSorting: true, manualPagination: true });
  const rows = table.getRowModel().rows;

  return (
    <div className={`panel overflow-hidden ${isFetching ? "opacity-75" : ""}`}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} className="border-b bg-muted/40 text-xs whitespace-nowrap">
                {headerGroup.headers.map((header, index) => (
                  <th key={header.id} className={`px-3 py-2.5 font-medium ${index <= 1 ? "text-left" : "text-right"}`}>
                    {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-8 text-center text-sm text-muted-foreground">
                  Không có mã nào khớp điều kiện lọc.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="figures border-b text-[13px] whitespace-nowrap hover:bg-accent/60">
                  {row.getVisibleCells().map((cell, index) => (
                    <td key={cell.id} className={`px-3 py-2 ${index <= 1 ? "text-left" : "text-right"}`}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <PaginationBar total={result.total} offset={result.offset} limit={result.limit} rowCount={result.rows.length} onOffsetChange={onOffsetChange} />
    </div>
  );
}
