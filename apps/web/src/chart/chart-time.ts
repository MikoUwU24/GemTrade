import type { Time, UTCTimestamp } from "lightweight-charts";

const MILLISECONDS_PER_SECOND = 1000;
const DATE_PART_WIDTH = 2;
const DIGITS_PATTERN = /^\d+$/;
// Lightweight Charts renders UTCTimestamp as UTC; shifting by UTC+7 (no DST in Vietnam) shows
// HOSE wall-clock time on the axis and crosshair without a custom formatter.
const VN_OFFSET_SECONDS = 25_200;

export function isIntradayTime(time: string): boolean {
  return DIGITS_PATTERN.test(time);
}

/** Epoch-ms strings become VN wall-clock UTCTimestamps; `YYYY-MM-DD` passes through. */
export function toChartTime(time: string): Time {
  if (isIntradayTime(time)) {
    return (Math.floor(Number(time) / MILLISECONDS_PER_SECOND) + VN_OFFSET_SECONDS) as UTCTimestamp;
  }
  return time;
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
