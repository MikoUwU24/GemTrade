import type { Timeframe } from "@gemtrade/contracts";

import type { Candle } from "../../chart-data";

/** Timeframes whose forming candle is folded from live 1m bars (1m itself merges frames directly). */
export type BucketTimeframe = Exclude<Timeframe, "1m">;
type IntradayBucketTimeframe = Extract<BucketTimeframe, "5m" | "15m" | "1h">;

const ONE_DAY_MS = 86_400_000;
const ONE_HOUR_MS = 3_600_000;
const VN_OFFSET_MS = 25_200_000;
const ISO_DATE_LENGTH = 10;
const SUNDAY = 0;
const DAYS_SINCE_MONDAY_ON_SUNDAY = 6;
const DIGITS_PATTERN = /^\d+$/;

// UTC+7 is a whole number of hours, so time_bucket's UTC alignment (ohlcv_5m/15m/1h) is also VN-aligned.
const INTRADAY_BUCKET_MS: Record<IntradayBucketTimeframe, number> = {
  "5m": 300_000,
  "15m": 900_000,
  "1h": ONE_HOUR_MS,
};

function isIntradayBucket(tf: BucketTimeframe): tf is IntradayBucketTimeframe {
  return tf in INTRADAY_BUCKET_MS;
}

/** VN trading date (YYYY-MM-DD) of an epoch-ms instant. */
function vnDateOf(epochMs: number): string {
  return new Date(epochMs + VN_OFFSET_MS).toISOString().slice(0, ISO_DATE_LENGTH);
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * ONE_DAY_MS).toISOString().slice(0, ISO_DATE_LENGTH);
}

/** Monday of the ISO week, matching time_bucket('1 week', date) (origin 2000-01-03, a Monday). */
function mondayOf(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const daysSinceMonday = weekday === SUNDAY ? DAYS_SINCE_MONDAY_ON_SUNDAY : weekday - 1;
  return shiftDate(date, -daysSinceMonday);
}

function monthStartOf(date: string): string {
  return `${date.slice(0, "YYYY-MM-".length)}01`;
}

/** Key of the bucket a 1m bar starting at `minuteMs` belongs to, in the format /bars returns for `tf`. */
export function bucketKey(tf: BucketTimeframe, minuteMs: number): string {
  if (isIntradayBucket(tf)) {
    const size = INTRADAY_BUCKET_MS[tf];
    return String(Math.floor(minuteMs / size) * size);
  }
  const date = vnDateOf(minuteMs);
  if (tf === "1D") return date;
  return tf === "1W" ? mondayOf(date) : monthStartOf(date);
}

/** Epoch ms of VN midnight on the trading date of `minuteMs`. */
export function vnDayStartMs(minuteMs: number): number {
  return Date.parse(`${vnDateOf(minuteMs)}T00:00:00Z`) - VN_OFFSET_MS;
}

/** Daily bars a 1W/1M bucket needs from before the live date, or null when there are none to fetch. */
export function priorDaysRange(
  tf: BucketTimeframe,
  liveMinuteMs: number,
): { readonly from: string; readonly to: string } | null {
  if (tf !== "1W" && tf !== "1M") return null;
  const liveDate = vnDateOf(liveMinuteMs);
  const from = bucketKey(tf, liveMinuteMs);
  return from === liveDate ? null : { from, to: shiftDate(liveDate, -1) };
}

/** OHLCV of chronologically ordered parts: first open, max high, min low, last close, summed volume. */
export function aggregateCandles(time: string, parts: readonly Candle[]): Candle | undefined {
  const first = parts[0];
  const last = parts.at(-1);
  if (first === undefined || last === undefined) return undefined;
  return {
    time,
    open: first.open,
    high: Math.max(...parts.map((part) => part.high)),
    low: Math.min(...parts.map((part) => part.low)),
    close: last.close,
    volume: parts.reduce((total, part) => total + part.volume, 0),
  };
}

/** Orders bucket keys: epoch-ms digit strings numerically, YYYY-MM-DD dates lexically. */
function compareKeys(first: string, second: string): number {
  if (DIGITS_PATTERN.test(first) && DIGITS_PATTERN.test(second)) return Number(first) - Number(second);
  return first.localeCompare(second);
}

export interface FoldLiveBucketInput {
  readonly tf: BucketTimeframe;
  /** REST candles of `tf`, oldest first. */
  readonly candles: readonly Candle[];
  /** 1m candles keyed by epoch-ms start (REST + live), deduplicated and oldest first. */
  readonly minutes: readonly Candle[];
  /** 1D candles of the bucket's days before the live date (1W/1M only). */
  readonly priorDays: readonly Candle[];
  /** Start of the newest live 1m bar; later 1m candles (a replayed day already in the DB) are ignored. */
  readonly liveMinuteMs: number;
}

function bucketParts(input: FoldLiveBucketInput, key: string): Candle[] {
  const { tf, minutes, priorDays, liveMinuteMs } = input;
  const minuteParts = minutes.filter((candle) => {
    const startMs = Number(candle.time);
    return startMs <= liveMinuteMs && bucketKey(tf, startMs) === key;
  });
  if (isIntradayBucket(tf)) return minuteParts;
  // Daily buckets take the live date from 1m bars and earlier dates from 1D bars, never both for one day.
  const liveDate = vnDateOf(liveMinuteMs);
  const earlierDays = priorDays.filter((day) => day.time >= key && day.time < liveDate);
  return [...earlierDays, ...minuteParts.filter((candle) => vnDateOf(Number(candle.time)) === liveDate)];
}

/**
 * Replaces (same key) or appends (newer key) the bucket holding `liveMinuteMs`, built from 1m bars so
 * a candle REST already aggregated is never counted twice. A bucket older than REST's last is ignored.
 */
export function foldLiveBucket(input: FoldLiveBucketInput): Candle[] {
  const { tf, candles, liveMinuteMs } = input;
  const key = bucketKey(tf, liveMinuteMs);
  const bucket = aggregateCandles(key, bucketParts(input, key));
  if (bucket === undefined) return [...candles];
  const last = candles.at(-1);
  if (last === undefined) return [bucket];
  const order = compareKeys(key, last.time);
  if (order < 0) return [...candles];
  if (order === 0) return [...candles.slice(0, -1), bucket];
  return [...candles, bucket];
}
