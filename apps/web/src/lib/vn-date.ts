import { MARKET_TIME_ZONE } from "@gemtrade/contracts";
import { zonedDateTimeParts, zonedLocalToUtcMs } from "@gemtrade/trading-core";

const DATE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = DATE_FORMATTERS.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
    DATE_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

/** An ISO instant as the calendar date `dd/MM/yyyy` in `timeZone`. */
export function formatVnDate(iso: string, timeZone: string = MARKET_TIME_ZONE.vn): string {
  return getDateFormatter(timeZone).format(new Date(iso));
}

/** A `<input type="datetime-local">` value read as wall-clock time in `timeZone`, to ISO UTC; null when empty or malformed. */
export function vnLocalToIso(local: string, timeZone: string = MARKET_TIME_ZONE.vn): string | null {
  const match = LOCAL_TIME.exec(local);
  if (match === null) return null;
  const utcMs = zonedLocalToUtcMs(`${local}${match[1] === undefined ? ":00" : ""}`, timeZone);
  return Number.isNaN(utcMs) ? null : new Date(utcMs).toISOString();
}

/** An ISO instant as a `datetime-local` value in `timeZone` wall-clock time. */
export function isoToVnLocal(iso: string, timeZone: string = MARKET_TIME_ZONE.vn): string {
  const parts = zonedDateTimeParts(Date.parse(iso), timeZone);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
