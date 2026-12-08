import type { BacktestTrade } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { flexRender } from "@tanstack/react-table";
import { getCoreRowModel, useLegacyTable, type LegacyColumnDef } from "@tanstack/react-table/legacy";
import { useMemo } from "react";
import {
  EXIT_REASON_LABELS,
  formatSignedPercent,
  formatSignedVnd,
  formatViInteger,
  formatVnd,
} from "./backtest-result";

interface BacktestTradesTableProperties {
  readonly trades: readonly BacktestTrade[];
}

function pnlToneClass(value: number): string {
  if (value > 0) return "text-up";
  if (value < 0) return "text-down";
  return "";
}

const TRADE_COLUMNS: LegacyColumnDef<BacktestTrade>[] = [
  {
    accessorKey: "symbol",
    header: "Mã",
    cell: ({ row }) => (
      <Link to="/symbol/$symbol" params={{ symbol: row.original.symbol }} className="ticker hover:underline">
        {row.original.symbol}
      </Link>
    ),
  },
  { accessorKey: "entryDate", header: "Ngày mua" },
  { accessorKey: "exitDate", header: "Ngày bán" },
  {
    accessorKey: "entryPrice",
    header: "Giá mua",
    cell: ({ row }) => <span className="figures">{formatVnd(row.original.entryPrice)}</span>,
  },
  {
    accessorKey: "exitPrice",
    header: "Giá bán",
    cell: ({ row }) => <span className="figures">{formatVnd(row.original.exitPrice)}</span>,
  },
  {
    accessorKey: "quantity",
    header: "Khối lượng",
    cell: ({ row }) => <span className="figures">{formatViInteger(row.original.quantity)}</span>,
  },
  {
    accessorKey: "pnl",
    header: "Lãi/lỗ",
    cell: ({ row }) => (
      <span className={`figures font-medium ${pnlToneClass(row.original.pnl)}`}>
        {formatSignedVnd(row.original.pnl)}
      </span>
    ),
  },
  {
    accessorKey: "pnlPct",
    header: "% Lãi/lỗ",
    cell: ({ row }) => (
      <span className={`figures font-medium ${pnlToneClass(row.original.pnlPct)}`}>
        {formatSignedPercent(row.original.pnlPct)}
      </span>
    ),
  },
  {
    accessorKey: "fee",
    header: "Phí",
    cell: ({ row }) => <span className="figures">{formatVnd(row.original.fee)}</span>,
  },
  {
    accessorKey: "tax",
    header: "Thuế",
    cell: ({ row }) => <span className="figures">{formatVnd(row.original.tax)}</span>,
  },
  {
    accessorKey: "exitReason",
    header: "Lý do đóng",
    cell: ({ row }) => EXIT_REASON_LABELS[row.original.exitReason],
  },
];

export function BacktestTradesTable({ trades }: BacktestTradesTableProperties) {
  const data = useMemo(() => [...trades], [trades]);
  const table = useLegacyTable({ data, columns: TRADE_COLUMNS, getCoreRowModel: getCoreRowModel() });

  return (
    <section aria-label="Danh sách giao dịch" className="space-y-2">
      <h2 className="text-base font-semibold">Danh sách giao dịch ({formatViInteger(trades.length)})</h2>
      {trades.length === 0 ? (
        <p className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">
          Không có giao dịch nào phát sinh trong kỳ backtest.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-panel">
          <table className="w-full text-left text-xs">
            <thead className="border-b bg-muted/40 text-muted-foreground">
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <th key={header.id} className="whitespace-nowrap px-3 py-2 font-medium">
                      {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y">
              {table.getRowModel().rows.map((row) => (
                <tr key={row.id} className="hover:bg-muted/30">
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="whitespace-nowrap px-3 py-2">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
