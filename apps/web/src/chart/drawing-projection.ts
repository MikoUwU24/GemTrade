import { MARKET_TIME_ZONE } from "@gemtrade/contracts";
import { zonedDateString } from "@gemtrade/trading-core";

import { candleTimeMillis, isIntradayTime, vnDateOfCandle } from "./chart-time";

const HALF = 2;

function firstAtOrAfter(times: readonly number[], target: number): number {
  let left = 0;
  let right = times.length;
  while (left < right) {
    const middle = Math.floor((left + right) / HALF);
    if (times[middle]! < target) left = middle + 1;
    else right = middle;
  }
  return left;
}

export function createDrawingProjection(
  keys: readonly string[],
  timeZone: string = MARKET_TIME_ZONE.vn,
) {
  const timestamps = keys.map((key) => candleTimeMillis(key, timeZone));
  const intraday = isIntradayTime(keys[0] ?? "");
  return (iso: string): string | undefined => {
    const target = Date.parse(iso);
    const index = firstAtOrAfter(timestamps, target);
    const next = keys[index];
    if (next && timestamps[index] === target) return next;
    const previous = keys[index - 1];
    if (!intraday) return next ? previous : undefined;
    const localDate = zonedDateString(target, timeZone);
    if (next && vnDateOfCandle(next, timeZone) === localDate) return next;
    if (previous && vnDateOfCandle(previous, timeZone) === localDate) return previous;
    return undefined;
  };
}
