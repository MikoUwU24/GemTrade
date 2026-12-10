import { z } from "zod";

/** Event kinds shown on /calendar (F-24, BR-128). */
export const CALENDAR_EVENT_KINDS = [
  "ex_date",
  "record_date",
  "payment_date",
  "cw_last_trading",
  "cw_maturity",
  "futures_last_trading",
  "holiday",
] as const;

export const CALENDAR_SCOPES = ["all", "watchlist", "holdings"] as const;

/** Longest range one request may ask for: a month view plus its leading/trailing weeks. */
export const CALENDAR_MAX_SPAN_DAYS = 62;

const MS_PER_DAY = 86_400_000;

export const calendarEventKindSchema = z.enum(CALENDAR_EVENT_KINDS);
export const calendarScopeSchema = z.enum(CALENDAR_SCOPES);

/** Range checks (to ≥ from, span ≤ 62 days) run in the route so they answer 422 CALENDAR_RANGE_INVALID. */
export const calendarQuerySchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  scope: calendarScopeSchema.default("all"),
});

export const calendarEventSchema = z.object({
  date: z.iso.date(),
  kind: calendarEventKindSchema,
  symbol: z.string().nullable(),
  title: z.string().min(1),
  detail: z.object({
    cashPerShare: z.int().positive().optional(),
    ratio: z.string().optional(),
    actionKind: z.string().optional(),
  }),
});

export const calendarEventsResponseSchema = z.object({
  events: z.array(calendarEventSchema),
});

/** Days covered by an inclusive ISO date range; negative when `to` is before `from`. */
export function calendarSpanDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY) + 1;
}

export function isCalendarRangeValid(from: string, to: string): boolean {
  const span = calendarSpanDays(from, to);
  return span >= 1 && span <= CALENDAR_MAX_SPAN_DAYS;
}

export type CalendarEventKind = z.infer<typeof calendarEventKindSchema>;
export type CalendarScope = z.infer<typeof calendarScopeSchema>;
export type CalendarQuery = z.infer<typeof calendarQuerySchema>;
export type CalendarEvent = z.infer<typeof calendarEventSchema>;
export type CalendarEventsResponse = z.infer<typeof calendarEventsResponseSchema>;
