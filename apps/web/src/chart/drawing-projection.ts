import { candleTimeMillis, isIntradayTime, vnDateOfCandle } from "./chart-time";

const ISO_DATE_LENGTH = 10;
const VN_OFFSET_MS = 25_200_000;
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

export function createDrawingProjection(keys: readonly string[]) {
  const timestamps = keys.map(candleTimeMillis);
  const intraday = isIntradayTime(keys[0] ?? "");
  return (iso: string): string | undefined => {
    const target = Date.parse(iso);
    const index = firstAtOrAfter(timestamps, target);
    const next = keys[index];
    if (next && timestamps[index] === target) return next;
    const previous = keys[index - 1];
    if (!intraday) return next ? previous : undefined;
    const vnDate = new Date(target + VN_OFFSET_MS).toISOString().slice(0, ISO_DATE_LENGTH);
    if (next && vnDateOfCandle(next) === vnDate) return next;
    if (previous && vnDateOfCandle(previous) === vnDate) return previous;
    return undefined;
  };
}
