import type { CalendarEvent } from "@gemtrade/contracts";

export interface CalendarCell {
  readonly date: string;
  readonly day: number;
  readonly inMonth: boolean;
}

export interface MonthGrid {
  readonly from: string;
  readonly to: string;
  readonly weeks: readonly (readonly CalendarCell[])[];
}

const MS_PER_DAY = 86_400_000;
const DAYS_PER_WEEK = 7;
const MONTHS_PER_YEAR = 12;
const ISO_DATE_LENGTH = 10;
const MONTH_KEY_LENGTH = 7;
const MONTH_DIGITS = 2;
const SUNDAY = 0;
// Six rows fit every month and keep the grid height fixed while paging months.
const MONTH_GRID_WEEKS = 6;

// Calendar dates are plain VN dates; UTC midnight arithmetic keeps them free of the browser's zone.
function toEpochDay(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / MS_PER_DAY;
}

function fromEpochDay(epochDay: number): string {
  return new Date(epochDay * MS_PER_DAY).toISOString().slice(0, ISO_DATE_LENGTH);
}

export function addDays(date: string, days: number): string {
  return fromEpochDay(toEpochDay(date) + days);
}

/** Monday of the week holding `date` (weeks run Monday to Sunday, as in VN calendars). */
export function weekOf(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const sinceMonday = weekday === SUNDAY ? DAYS_PER_WEEK - 1 : weekday - 1;
  return addDays(date, -sinceMonday);
}

function cellFor(date: string, month: string | null): CalendarCell {
  const day = Number(date.split("-")[2]);
  return { date, day, inMonth: month === null || date.startsWith(month) };
}

export function weekDays(monday: string): CalendarCell[] {
  return Array.from({ length: DAYS_PER_WEEK }, (_, offset) => cellFor(addDays(monday, offset), null));
}

/** `month` is `YYYY-MM`; `delta` months forward (negative for back). */
export function shiftMonth(month: string, delta: number): string {
  const [year = 0, monthNumber = 1] = month.split("-").map(Number);
  const index = year * MONTHS_PER_YEAR + (monthNumber - 1) + delta;
  const nextYear = Math.floor(index / MONTHS_PER_YEAR);
  const nextMonth = (index % MONTHS_PER_YEAR) + 1;
  return `${String(nextYear)}-${String(nextMonth).padStart(MONTH_DIGITS, "0")}`;
}

/** Six Monday-to-Sunday weeks starting with the week of the 1st of `month` (`YYYY-MM`). */
export function monthGrid(month: string): MonthGrid {
  const from = weekOf(`${month}-01`);
  const to = addDays(from, MONTH_GRID_WEEKS * DAYS_PER_WEEK - 1);
  const weeks = Array.from({ length: MONTH_GRID_WEEKS }, (_, week) =>
    Array.from({ length: DAYS_PER_WEEK }, (_, offset) =>
      cellFor(addDays(from, week * DAYS_PER_WEEK + offset), month),
    ),
  );
  return { from, to, weeks };
}

export function groupEventsByDate(events: readonly CalendarEvent[]): ReadonlyMap<string, readonly CalendarEvent[]> {
  const grouped = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    const bucket = grouped.get(event.date);
    if (bucket === undefined) grouped.set(event.date, [event]);
    else bucket.push(event);
  }
  return grouped;
}

export function monthOf(date: string): string {
  return date.slice(0, MONTH_KEY_LENGTH);
}
