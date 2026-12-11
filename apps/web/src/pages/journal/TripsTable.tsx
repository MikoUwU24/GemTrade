import type { RoundTrip } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";

import { formatInteger, formatSignedVnd, pnlTone } from "./journal-format";

type SortKey = "closedAt" | "pnl";
interface SortState { readonly key: SortKey; readonly descending: boolean }

interface TripsTableProperties {
  readonly trips: readonly RoundTrip[];
  readonly selectedOrderId: string | null;
  readonly onEditNote: (orderId: string) => void;
}

const VN_DATE = new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit", year: "numeric" });
const CELL = "px-3 py-2";

function compareTrips(sort: SortState) {
  return (left: RoundTrip, right: RoundTrip): number => {
    const order = sort.key === "pnl" ? left.pnl - right.pnl : left.closedAt.localeCompare(right.closedAt);
    return sort.descending ? -order : order;
  };
}

interface SortButtonProperties {
  readonly label: string;
  readonly column: SortKey;
  readonly sort: SortState;
  readonly onSort: (column: SortKey) => void;
}

function SortButton({ label, column, sort, onSort }: SortButtonProperties) {
  const handleClick = useCallback(() => onSort(column), [column, onSort]);
  const arrow = sort.key === column ? (sort.descending ? " ↓" : " ↑") : "";
  return <button type="button" onClick={handleClick}>{`${label}${arrow}`}</button>;
}

interface TripRowProperties {
  readonly trip: RoundTrip;
  readonly selected: boolean;
  readonly onEditNote: (orderId: string) => void;
}

function TripRow({ trip, selected, onEditNote }: TripRowProperties) {
  // A trip's note lives on the order that opened it.
  const openingOrderId = trip.orderIds[0]!;
  const handleEdit = useCallback(() => onEditNote(openingOrderId), [onEditNote, openingOrderId]);
  return (
    <tr data-testid="journal-trip" className={selected ? "bg-muted/40" : "hover:bg-muted/30"}>
      <td className={CELL}>
        <Link to="/symbol/$symbol" params={{ symbol: trip.symbol }} className="ticker hover:underline">{trip.symbol}</Link>
      </td>
      <td className={`figures ${CELL}`}>{VN_DATE.format(new Date(trip.openedAt))}</td>
      <td className={`figures ${CELL}`}>{VN_DATE.format(new Date(trip.closedAt))}</td>
      <td className={`figures ${CELL}`}>{formatInteger(trip.quantity)}</td>
      <td className={`figures ${CELL}`}>{formatInteger(trip.holdingSessions)}</td>
      <td className={`figures ${CELL} font-medium ${pnlTone(trip.pnl)}`}>{formatSignedVnd(trip.pnl)}</td>
      <td className={CELL}>{trip.tags.join(", ")}</td>
      <td className={CELL}>
        <button type="button" className="text-primary hover:underline" onClick={handleEdit}>Ghi chú</button>
      </td>
    </tr>
  );
}

export function TripsTable({ trips, selectedOrderId, onEditNote }: TripsTableProperties) {
  const [sort, setSort] = useState<SortState>({ key: "closedAt", descending: true });
  const rows = useMemo(() => trips.toSorted(compareTrips(sort)), [sort, trips]);
  const handleSort = useCallback((key: SortKey) => {
    setSort((previous) => ({ key, descending: previous.key === key ? !previous.descending : true }));
  }, []);

  if (trips.length === 0) {
    return <p className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">Chưa có giao dịch khép kín trong giai đoạn này.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-md border bg-panel">
      <table className="w-full text-left text-xs">
        <thead className="border-b bg-muted/40 text-muted-foreground">
          <tr>
            <th className={`${CELL} font-medium`}>Mã</th>
            <th className={`${CELL} font-medium`}>Mở</th>
            <th className={`${CELL} font-medium`}><SortButton label="Đóng" column="closedAt" sort={sort} onSort={handleSort} /></th>
            <th className={`${CELL} font-medium`}>Khối lượng</th>
            <th className={`${CELL} font-medium`}>Phiên</th>
            <th className={`${CELL} font-medium`}><SortButton label="Lãi/lỗ" column="pnl" sort={sort} onSort={handleSort} /></th>
            <th className={`${CELL} font-medium`}>Nhãn</th>
            <th className={`${CELL} font-medium`}><span className="sr-only">Ghi chú</span></th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((trip) => (
            <TripRow key={`${trip.symbol}-${trip.openedAt}-${trip.closedAt}`} trip={trip} selected={trip.orderIds[0] === selectedOrderId} onEditNote={onEditNote} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
