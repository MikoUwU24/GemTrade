import { MARKET_TIME_ZONE } from "@gemtrade/contracts";

const VN_TIME_ZONE = MARKET_TIME_ZONE.vn;
const FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/;

export interface ZonedParts {
  readonly year: string;
  readonly month: string;
  readonly day: string;
  readonly hour: string;
  readonly minute: string;
  readonly second: string;
}

export interface ZonedDateTimeInput {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour?: number;
  readonly minute?: number;
  readonly second?: number;
}

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = FORMATTERS.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

/** Calendar and clock components of an instant in the given IANA time zone. */
export function zonedDateTimeParts(epochMs: number, timeZone: string = VN_TIME_ZONE): ZonedParts {
  const parts = getPartsFormatter(timeZone).formatToParts(new Date(epochMs));
  const values: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = part.value;
  }
  const hour = values["hour"] ?? "00";
  return {
    year: values["year"] ?? "1970",
    month: values["month"] ?? "01",
    day: values["day"] ?? "01",
    hour: hour === "24" ? "00" : hour,
    minute: values["minute"] ?? "00",
    second: values["second"] ?? "00",
  };
}

/** Calendar date (`YYYY-MM-DD`) of an instant in the given IANA time zone. */
export function zonedDateString(epochMs: number, timeZone: string = VN_TIME_ZONE): string {
  const parts = zonedDateTimeParts(epochMs, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Instant shifted to UTC epoch ms representing the wall-clock time in `timeZone`. */
export function wallClockUtcMs(epochMs: number, timeZone: string = VN_TIME_ZONE): number {
  const parts = zonedDateTimeParts(epochMs, timeZone);
  return Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
}

/** Converts wall-clock components in `timeZone` to true UTC epoch ms using two-step DST refinement. */
export function zonedWallTimeToUtcMs(
  input: ZonedDateTimeInput,
  timeZone: string = VN_TIME_ZONE,
): number {
  const utcGuess = Date.UTC(
    input.year,
    input.month - 1,
    input.day,
    input.hour ?? 0,
    input.minute ?? 0,
    input.second ?? 0,
  );
  const firstOffset = wallClockUtcMs(utcGuess, timeZone) - utcGuess;
  const candidate = utcGuess - firstOffset;
  const secondOffset = wallClockUtcMs(candidate, timeZone) - candidate;
  return utcGuess - secondOffset;
}

/** Parses `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm[:ss]` in `timeZone` to UTC epoch ms (`NaN` if invalid). */
export function zonedLocalToUtcMs(
  localDateTime: string,
  timeZone: string = VN_TIME_ZONE,
): number {
  const match = LOCAL_PATTERN.exec(localDateTime);
  if (match === null) return Number.NaN;
  return zonedWallTimeToUtcMs(
    {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
      hour: match[4] === undefined ? 0 : Number(match[4]),
      minute: match[5] === undefined ? 0 : Number(match[5]),
      second: match[6] === undefined ? 0 : Number(match[6]),
    },
    timeZone,
  );
}

/** UTC epoch ms of midnight (`00:00:00`) on `YYYY-MM-DD` in `timeZone`. */
export function zonedMidnightMs(date: string, timeZone: string = VN_TIME_ZONE): number {
  return zonedLocalToUtcMs(date, timeZone);
}
