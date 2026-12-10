import type { CalendarEvent, CalendarEventKind, CalendarScope } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import { messageForError } from "../../auth/error-messages";
import { useMe } from "../../auth/use-me";
import { SegmentedTabs } from "../../components/SegmentedTabs";
import {
  addDays,
  type CalendarCell,
  groupEventsByDate,
  monthGrid,
  shiftMonth,
  weekDays,
} from "./calendar-grid";
import { useCalendarEvents } from "./use-calendar";

export type CalendarView = "month" | "week";

export interface CalendarSearch {
  readonly view: CalendarView;
  readonly month: string;
  readonly week: string;
  readonly scope: CalendarScope;
}

const DAYS_PER_WEEK = 7;
const WEEKDAY_LABELS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"] as const;

const KIND_SHORT_LABELS: Readonly<Record<CalendarEventKind, string>> = {
  ex_date: "GDKHQ",
  record_date: "Chốt quyền",
  payment_date: "Thanh toán",
  cw_last_trading: "GD cuối CW",
  cw_maturity: "Đáo hạn CW",
  futures_last_trading: "GD cuối HĐTL",
  holiday: "Nghỉ lễ",
};

const VIEW_OPTIONS = [
  { value: "month", label: "Tháng" },
  { value: "week", label: "Tuần" },
] as const satisfies readonly { value: CalendarView; label: string }[];

const PUBLIC_SCOPES = [{ value: "all", label: "Tất cả" }] as const satisfies readonly { value: CalendarScope; label: string }[];
const SIGNED_IN_SCOPES = [
  ...PUBLIC_SCOPES,
  { value: "watchlist", label: "Watchlist" },
  { value: "holdings", label: "Danh mục" },
] as const satisfies readonly { value: CalendarScope; label: string }[];

function dateParts(date: string): { readonly year: string; readonly month: string; readonly day: string } {
  const [year = "", month = "", day = ""] = date.split("-");
  return { year, month, day };
}

function dayMonth(date: string): string {
  const { month, day } = dateParts(date);
  return `${day}/${month}`;
}

function fullDate(date: string): string {
  return `${dayMonth(date)}/${dateParts(date).year}`;
}

function periodHeading(search: CalendarSearch): string {
  if (search.view === "week") {
    const sunday = addDays(search.week, DAYS_PER_WEEK - 1);
    return `Tuần ${dayMonth(search.week)} – ${fullDate(sunday)}`;
  }
  const { year, month } = dateParts(search.month);
  return `Tháng ${String(Number(month))}/${year}`;
}

function EventChip({ event }: { readonly event: CalendarEvent }) {
  if (event.symbol === null) {
    return <span className="block truncate text-[11px] font-medium text-muted-foreground">{event.title}</span>;
  }
  return (
    <Link
      to="/symbol/$symbol"
      params={{ symbol: event.symbol }}
      title={event.title}
      className="block truncate rounded bg-muted px-1 py-0.5 text-[11px] hover:bg-accent"
    >
      {`${event.symbol} · ${KIND_SHORT_LABELS[event.kind]}`}
    </Link>
  );
}

function DayCell({ cell, events }: { readonly cell: CalendarCell; readonly events: readonly CalendarEvent[] }) {
  const isHoliday = events.some((event) => event.kind === "holiday");
  const tone = isHoliday ? "bg-muted/60" : "bg-panel";
  return (
    <div
      role="gridcell"
      aria-label={fullDate(cell.date)}
      className={`flex min-h-20 flex-col gap-0.5 border-t border-l p-1 ${tone} ${cell.inMonth ? "" : "opacity-50"}`}
    >
      <span className="text-xs tabular-nums text-muted-foreground">{cell.day}</span>
      {events.map((event) => (
        <EventChip key={`${event.kind}:${event.symbol ?? ""}:${event.title}`} event={event} />
      ))}
    </div>
  );
}

function CalendarGrid({
  weeks,
  eventsByDate,
}: {
  readonly weeks: readonly (readonly CalendarCell[])[];
  readonly eventsByDate: ReadonlyMap<string, readonly CalendarEvent[]>;
}) {
  return (
    <div role="grid" aria-label="Lịch sự kiện" className="grid grid-cols-7 border-r border-b">
      {WEEKDAY_LABELS.map((label) => (
        <div key={label} role="columnheader" className="border-t border-l px-1 py-1 text-xs font-semibold">
          {label}
        </div>
      ))}
      {weeks.map((week) => (
        <div key={week[0]?.date} role="row" className="contents">
          {week.map((cell) => (
            <DayCell key={cell.date} cell={cell} events={eventsByDate.get(cell.date) ?? []} />
          ))}
        </div>
      ))}
    </div>
  );
}

function visibleRange(search: CalendarSearch) {
  if (search.view === "week") {
    return { from: search.week, to: addDays(search.week, DAYS_PER_WEEK - 1), weeks: [weekDays(search.week)] };
  }
  return monthGrid(search.month);
}

function CalendarBody({ search }: { readonly search: CalendarSearch }) {
  const range = useMemo(() => visibleRange(search), [search]);
  const query = useCalendarEvents({ from: range.from, to: range.to, scope: search.scope });
  const events = useMemo(() => query.data?.events ?? [], [query.data]);
  const eventsByDate = useMemo(() => groupEventsByDate(events), [events]);

  if (query.isError) return <p className="text-sm text-destructive">{messageForError(query.error)}</p>;
  return (
    <>
      <CalendarGrid weeks={range.weeks} eventsByDate={eventsByDate} />
      {query.isSuccess && events.length === 0 && (
        <p className="text-sm text-muted-foreground">Không có sự kiện nào trong khoảng này.</p>
      )}
    </>
  );
}

export function CalendarPage({
  search,
  onSearchChange,
}: {
  readonly search: CalendarSearch;
  readonly onSearchChange: (next: CalendarSearch) => void;
}) {
  const { me } = useMe();
  const scopes = me ? SIGNED_IN_SCOPES : PUBLIC_SCOPES;
  const scope = me ? search.scope : "all";
  const effective = useMemo(() => ({ ...search, scope }), [search, scope]);

  const handleView = useCallback((view: CalendarView) => onSearchChange({ ...effective, view }), [effective, onSearchChange]);
  const handleScope = useCallback((next: CalendarScope) => onSearchChange({ ...effective, scope: next }), [effective, onSearchChange]);
  const step = useCallback(
    (direction: number) =>
      onSearchChange(
        effective.view === "week"
          ? { ...effective, week: addDays(effective.week, direction * DAYS_PER_WEEK) }
          : { ...effective, month: shiftMonth(effective.month, direction) },
      ),
    [effective, onSearchChange],
  );
  const handlePrevious = useCallback(() => step(-1), [step]);
  const handleNext = useCallback(() => step(1), [step]);
  const unit = effective.view === "week" ? "Tuần" : "Tháng";

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold">{periodHeading(effective)}</h1>
        <button type="button" onClick={handlePrevious} className="rounded border px-2 py-1 text-sm hover:bg-muted">
          {`${unit} trước`}
        </button>
        <button type="button" onClick={handleNext} className="rounded border px-2 py-1 text-sm hover:bg-muted">
          {`${unit} sau`}
        </button>
        <SegmentedTabs label="Chế độ xem" options={VIEW_OPTIONS} value={effective.view} onChange={handleView} />
        <SegmentedTabs label="Phạm vi" options={scopes} value={scope} onChange={handleScope} />
      </div>
      <CalendarBody search={effective} />
    </main>
  );
}
