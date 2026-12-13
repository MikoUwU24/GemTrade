const FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const MAX_MONTH = 12;
const MAX_DAY = 31;
const MAX_HOUR = 23;
const MAX_MINUTE = 59;
const MAX_SECOND = 59;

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
export function zonedDateTimeParts(epochMs: number, timeZone: string): ZonedParts {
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
export function zonedDateString(epochMs: number, timeZone: string): string {
  const parts = zonedDateTimeParts(epochMs, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Instant shifted to UTC epoch ms representing the wall-clock time in `timeZone`. */
export function wallClockUtcMs(epochMs: number, timeZone: string): number {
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
  timeZone: string,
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
  const candidateWallTime = wallClockUtcMs(candidate, timeZone);
  if (candidateWallTime === utcGuess) return candidate;
  // When the clocks jump forward, neither offset maps the missing hour back to itself.
  const corrected = candidate + (utcGuess - candidateWallTime);
  return wallClockUtcMs(corrected, timeZone) === utcGuess ? corrected : Number.NaN;
}

function isValidLocalComponents(parts: Required<ZonedDateTimeInput>): boolean {
  if (parts.month < 1 || parts.month > MAX_MONTH) return false;
  if (parts.day < 1 || parts.day > MAX_DAY) return false;
  if (parts.hour > MAX_HOUR || parts.minute > MAX_MINUTE || parts.second > MAX_SECOND) return false;
  const check = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  return (
    check.getUTCFullYear() === parts.year &&
    check.getUTCMonth() + 1 === parts.month &&
    check.getUTCDate() === parts.day
  );
}

/** Parses `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm[:ss]` in `timeZone` to UTC epoch ms (`NaN` if invalid). */
export function zonedLocalToUtcMs(
  localDateTime: string,
  timeZone: string,
): number {
  const match = LOCAL_PATTERN.exec(localDateTime);
  if (match === null) return Number.NaN;
  const parts: Required<ZonedDateTimeInput> = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: match[4] === undefined ? 0 : Number(match[4]),
    minute: match[5] === undefined ? 0 : Number(match[5]),
    second: match[6] === undefined ? 0 : Number(match[6]),
  };
  if (!isValidLocalComponents(parts)) return Number.NaN;
  return zonedWallTimeToUtcMs(parts, timeZone);
}

/** UTC epoch ms of midnight (`00:00:00`) on `YYYY-MM-DD` in `timeZone`. */
export function zonedMidnightMs(date: string, timeZone: string): number {
  return zonedLocalToUtcMs(date, timeZone);
}
