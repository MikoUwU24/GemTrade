import type { Bar1m, Timeframe } from "@gemtrade/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useApi } from "../../api/context";
import { toCandles, type Candle } from "../../chart-data";
import { useRealtime } from "../../realtime/RealtimeProvider";
import { useClosedBars, useLiveBar } from "../../realtime/use-live-bar";

const DECIMAL_BASE = 10;
const DIGITS_PATTERN = /^\d+$/;
const GAP_FILL_LIMIT = 500;
const ONE_MINUTE_MS = 60_000;
const IDX_OPEN = 1;
const IDX_HIGH = 2;
const IDX_LOW = 3;
const IDX_CLOSE = 4;
const IDX_VOLUME = 5;

export function mergeLiveBar(
  candles: readonly Candle[],
  bar: Bar1m,
  closedOrOptions: boolean | { readonly closed: boolean; readonly priceScale?: number },
): Candle[] {
  const priceScale =
    typeof closedOrOptions === "boolean" ? 0 : (closedOrOptions.priceScale ?? 0);
  const divisor = DECIMAL_BASE ** priceScale;
  const barTime = bar[0];
  const nextCandle: Candle = {
    time: String(barTime),
    open: bar[IDX_OPEN] / divisor,
    high: bar[IDX_HIGH] / divisor,
    low: bar[IDX_LOW] / divisor,
    close: bar[IDX_CLOSE] / divisor,
    volume: bar[IDX_VOLUME],
  };

  const last = candles.at(-1);
  if (!last) return [nextCandle];
  const lastTime = Number(last.time);
  if (!Number.isFinite(lastTime)) return [...candles];
  if (barTime < lastTime) return [...candles];
  if (barTime === lastTime) {
    return [...candles.slice(0, -1), nextCandle];
  }
  return [...candles, nextCandle];
}

export function gapFillFrom(candles: readonly Candle[]): number | null {
  const last = candles.at(-1);
  if (!last || !DIGITS_PATTERN.test(last.time)) return null;
  const parsed = Number(last.time);
  return Number.isFinite(parsed) ? parsed : null;
}

export function mergeGapFillCandles(
  baseCandles: readonly Candle[],
  gapCandles: readonly Candle[],
): Candle[] {
  if (gapCandles.length === 0) return [...baseCandles];
  const byTime = new Map<string, Candle>();
  for (const candle of baseCandles) byTime.set(candle.time, candle);
  for (const candle of gapCandles) byTime.set(candle.time, candle);
  return [...byTime.values()].sort((first, second) => Number(first.time) - Number(second.time));
}

export function closedBarsToCandles(bars: readonly Bar1m[], priceScale: number): Candle[] {
  return bars.reduce<Candle[]>((candles, bar) => mergeLiveBar(candles, bar, { closed: true, priceScale }), []);
}

/** Bucket of the earliest live bar after `afterMs`, or null when live data has not passed REST yet. */
export function firstLiveTimeAfter(
  closedBars: readonly Bar1m[],
  liveBar: Bar1m | undefined,
  afterMs: number,
): number | null {
  const times = [...closedBars.map((bar) => bar[0]), ...(liveBar ? [liveBar[0]] : [])];
  const later = times.filter((time) => time > afterMs);
  return later.length === 0 ? null : Math.min(...later);
}

/** True when at least one whole minute is missing between the last REST bar and the first live bar. */
export function hasMinuteGap(lastRestMs: number, firstLiveMs: number): boolean {
  return firstLiveMs - lastRestMs > ONE_MINUTE_MS;
}

function useGapFillFetch(symbol: string, onGapCandles: (incoming: readonly Candle[]) => void): (from: number) => void {
  const api = useApi();
  return useCallback(
    (from: number) => {
      // fire-and-forget: a failed gap-fill leaves the gap visible until the next reconnect or reload.
      api
        .getBars({ symbol, tf: "1m", from: String(from), limit: GAP_FILL_LIMIT })
        .then((response) => {
          onGapCandles(toCandles(response.bars, response.priceScale));
        })
        .catch((error: unknown) => {
          console.warn(`live candles: gap-fill for ${symbol} failed`, error);
        });
    },
    [api, symbol, onGapCandles],
  );
}

function useReconnectGapFill(
  isOneMinute: boolean,
  handlers: { readonly getCandles: () => readonly Candle[]; readonly fetchGap: (from: number) => void },
): void {
  const { client } = useRealtime();
  const { getCandles, fetchGap } = handlers;
  useEffect(() => {
    if (!client || !isOneMinute) return;
    return client.onReconnect(() => {
      const from = gapFillFrom(getCandles());
      if (from !== null) fetchGap(from);
    });
  }, [client, isOneMinute, getCandles, fetchGap]);
}

/** Fills the minutes between the REST load and the first live bar once per (symbol, last REST bar). */
function useFirstBarGapFill(
  symbol: string,
  gap: { readonly lastRestMs: number | null; readonly firstLiveMs: number | null },
  fetchGap: (from: number) => void,
): void {
  const requestedReference = useRef(new Set<string>());
  const { lastRestMs, firstLiveMs } = gap;
  useEffect(() => {
    if (lastRestMs === null || firstLiveMs === null || !hasMinuteGap(lastRestMs, firstLiveMs)) return;
    const key = `${symbol}:${lastRestMs}`;
    if (requestedReference.current.has(key)) return;
    requestedReference.current.add(key);
    fetchGap(lastRestMs);
  }, [symbol, lastRestMs, firstLiveMs, fetchGap]);
}

export interface UseLiveCandlesOptions {
  readonly symbol: string;
  /** Channel code for `bar:{liveSymbol}:1m`; "" disables the live subscription. */
  readonly liveSymbol: string;
  readonly tf: Timeframe;
  readonly baseCandles: readonly Candle[] | undefined;
  readonly priceScale: number;
}

export interface LiveCandlesResult {
  readonly candles: Candle[] | undefined;
  /** REST + gap-fill + closed live bars; changes once per closed minute, never on partial frames. */
  readonly indicatorCandles: Candle[] | undefined;
}

function useMergedOneMinuteCandles(
  options: UseLiveCandlesOptions & { readonly gapCandles: readonly Candle[]; readonly closedBars: readonly Bar1m[] },
) {
  const { tf, baseCandles, gapCandles, closedBars, priceScale } = options;
  const isOneMinute = tf === "1m";
  const restCandles = useMemo(() => {
    if (!baseCandles) return undefined;
    return isOneMinute ? mergeGapFillCandles(baseCandles, gapCandles) : [...baseCandles];
  }, [baseCandles, gapCandles, isOneMinute]);
  // Closed bars live in the store from subscription on, so frames that beat the REST load still merge.
  const mergedBase = useMemo(() => {
    if (!restCandles || !isOneMinute) return restCandles;
    return mergeGapFillCandles(restCandles, closedBarsToCandles(closedBars, priceScale));
  }, [restCandles, isOneMinute, closedBars, priceScale]);
  return { restCandles, mergedBase };
}

export function useLiveCandles(options: UseLiveCandlesOptions): LiveCandlesResult {
  const { symbol, liveSymbol, tf, priceScale } = options;
  const isOneMinute = tf === "1m";
  const liveBar = useLiveBar(liveSymbol, isOneMinute);
  const closedBars = useClosedBars(liveSymbol);
  const [gapCandles, setGapCandles] = useState<readonly Candle[]>([]);
  const latestCandlesReference = useRef<readonly Candle[]>([]);

  useEffect(() => {
    setGapCandles([]);
  }, [symbol, tf]);

  const { restCandles, mergedBase } = useMergedOneMinuteCandles({ ...options, gapCandles, closedBars });
  const candles = useMemo(
    () =>
      mergedBase && isOneMinute && liveBar
        ? mergeLiveBar(mergedBase, liveBar.b, { closed: liveBar.closed, priceScale })
        : mergedBase,
    [mergedBase, isOneMinute, liveBar, priceScale],
  );

  useEffect(() => {
    latestCandlesReference.current = candles ?? [];
  }, [candles]);

  const onGapCandles = useCallback(
    (incoming: readonly Candle[]) => setGapCandles((previous) => mergeGapFillCandles(previous, incoming)),
    [],
  );
  const fetchGap = useGapFillFetch(symbol, onGapCandles);
  const getCandles = useCallback(() => latestCandlesReference.current, []);
  useReconnectGapFill(isOneMinute, { getCandles, fetchGap });

  const lastRestMs = isOneMinute && restCandles ? gapFillFrom(restCandles) : null;
  const firstLiveMs = lastRestMs === null ? null : firstLiveTimeAfter(closedBars, liveBar?.b, lastRestMs);
  useFirstBarGapFill(symbol, { lastRestMs, firstLiveMs }, fetchGap);

  return { candles, indicatorCandles: mergedBase };
}
