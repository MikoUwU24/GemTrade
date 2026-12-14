import { MARKET_TIME_ZONE } from "@gemtrade/contracts";
import {
  wallClockUtcMs,
  zonedDateString,
  zonedDateTimeParts,
  zonedMidnightMs,
  zonedWallTimeToUtcMs,
} from "@gemtrade/trading-core";
import type { Time, UTCTimestamp } from "lightweight-charts";

const MILLISECONDS_PER_SECOND = 1000;
const DATE_PART_WIDTH = 2;
const MONTH_INDEX_OFFSET = 1;
const DIGITS_PATTERN = /^\d+$/;
const ISO_DATE_WIDTH = 10;

export function isIntradayTime(time: string): boolean {
  return DIGITS_PATTERN.test(time);
}

/** Convert chart bar keys to comparable instants, using market midnight in `timeZone` for daily bars. */
export function candleTimeMillis(time: string, timeZone: string = MARKET_TIME_ZONE.vn): number {
  return isIntradayTime(time)
    ? Number(time)
    : zonedMidnightMs(time, timeZone);
}

export function vnDateOfCandle(time: string, timeZone: string = MARKET_TIME_ZONE.vn): string {
  return isIntradayTime(time)
    ? zonedDateString(Number(time), timeZone)
    : time.slice(0, ISO_DATE_WIDTH);
}

/** Epoch-ms strings become wall-clock UTCTimestamps in `timeZone`; `YYYY-MM-DD` passes through. */
export function toChartTime(time: string, timeZone: string = MARKET_TIME_ZONE.vn): Time {
  if (isIntradayTime(time)) {
    return Math.floor(wallClockUtcMs(Number(time), timeZone) / MILLISECONDS_PER_SECOND) as UTCTimestamp;
  }
  return time;
}

/** Legend label: intraday keys as wall-clock `dd/MM HH:mm` in `timeZone`; daily+ `YYYY-MM-DD` keys unchanged. */
export function formatLegendTime(time: string, timeZone: string = MARKET_TIME_ZONE.vn): string {
  if (!isIntradayTime(time)) return time;
  const parts = zonedDateTimeParts(Number(time), timeZone);
  return `${parts.day}/${parts.month} ${parts.hour}:${parts.minute}`;
}

/** Inverse of `toChartTime`: returns the candle's original time key. */
export function fromChartTime(time: Time, timeZone: string = MARKET_TIME_ZONE.vn): string {
  if (typeof time === "string") return time;
  if (typeof time === "number") {
    const wallClock = new Date(time * MILLISECONDS_PER_SECOND);
    return String(
      zonedWallTimeToUtcMs(
        {
          year: wallClock.getUTCFullYear(),
          month: wallClock.getUTCMonth() + MONTH_INDEX_OFFSET,
          day: wallClock.getUTCDate(),
          hour: wallClock.getUTCHours(),
          minute: wallClock.getUTCMinutes(),
          second: wallClock.getUTCSeconds(),
        },
        timeZone,
      ),
    );
  }
  const pad = (part: number) => String(part).padStart(DATE_PART_WIDTH, "0");
  return `${time.year}-${pad(time.month)}-${pad(time.day)}`;
}
