import type { Time, UTCTimestamp } from "lightweight-charts";

const MILLISECONDS_PER_SECOND = 1000;
const DATE_PART_WIDTH = 2;
const MONTH_INDEX_OFFSET = 1;
const DIGITS_PATTERN = /^\d+$/;
// Lightweight Charts renders UTCTimestamp as UTC; shifting by UTC+7 (no DST in Vietnam) shows
// HOSE wall-clock time on the axis and crosshair without a custom formatter.
const VN_OFFSET_SECONDS = 25_200;
const ISO_DATE_WIDTH = 10;

export function isIntradayTime(time: string): boolean {
  return DIGITS_PATTERN.test(time);
}

/** Convert chart bar keys to comparable instants, using VN midnight for daily bars. */
export function candleTimeMillis(time: string): number {
  return isIntradayTime(time)
    ? Number(time)
    : Date.parse(`${time}T00:00:00+07:00`);
}

export function vnDateOfCandle(time: string): string {
  return isIntradayTime(time)
    ? new Date(Number(time) + VN_OFFSET_SECONDS * MILLISECONDS_PER_SECOND).toISOString().slice(0, ISO_DATE_WIDTH)
    : time.slice(0, ISO_DATE_WIDTH);
}

/** Epoch-ms strings become VN wall-clock UTCTimestamps; `YYYY-MM-DD` passes through. */
export function toChartTime(time: string): Time {
  if (isIntradayTime(time)) {
    return (Math.floor(Number(time) / MILLISECONDS_PER_SECOND) + VN_OFFSET_SECONDS) as UTCTimestamp;
  }
  return time;
}

/** Legend label: intraday keys as VN wall-clock `dd/MM HH:mm`; daily+ `YYYY-MM-DD` keys unchanged. */
export function formatLegendTime(time: string): string {
  if (!isIntradayTime(time)) return time;
  const wallClock = new Date(Number(time) + VN_OFFSET_SECONDS * MILLISECONDS_PER_SECOND);
  const pad = (part: number) => String(part).padStart(DATE_PART_WIDTH, "0");
  return `${pad(wallClock.getUTCDate())}/${pad(wallClock.getUTCMonth() + MONTH_INDEX_OFFSET)} ${pad(wallClock.getUTCHours())}:${pad(wallClock.getUTCMinutes())}`;
}

/** Inverse of `toChartTime`: returns the candle's original time key. */
export function fromChartTime(time: Time): string {
  if (typeof time === "string") return time;
  if (typeof time === "number") {
    return String((time - VN_OFFSET_SECONDS) * MILLISECONDS_PER_SECOND);
  }
  const pad = (part: number) => String(part).padStart(DATE_PART_WIDTH, "0");
  return `${time.year}-${pad(time.month)}-${pad(time.day)}`;
}
