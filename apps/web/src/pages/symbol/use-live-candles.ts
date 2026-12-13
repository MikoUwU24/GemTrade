import type { Bar1m, PriceClass, Timeframe } from "@gemtrade/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useApi } from "../../api/context";
import { toCandles, type Candle } from "../../chart-data";
import type { LiveBarState } from "../../realtime/market-store";
import { useRealtime } from "../../realtime/RealtimeProvider";
import { useClosedBars, useLiveBar } from "../../realtime/use-live-bar";
import { closedBarsToCandles, mergeGapFillCandles, mergeLiveBar } from "./live-candle-merge";
import { useLiveBucketCandles } from "./use-live-bucket";

export { closedBarsToCandles, mergeGapFillCandles, mergeLiveBar } from "./live-candle-merge";

const DIGITS_PATTERN = /^\d+$/;
const GAP_FILL_LIMIT = 500;
const ONE_MINUTE_MS = 60_000;

export function gapFillFrom(candles: readonly Candle[]): number | null {
  const last = candles.at(-1);
  if (!last || !DIGITS_PATTERN.test(last.time)) return null;
  const parsed = Number(last.time);
  return Number.isFinite(parsed) ? parsed : null;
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
  readonly timeZone?: string | undefined;
  readonly priceClass?: PriceClass | undefined;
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
  const { symbol, liveSymbol, tf, priceScale, timeZone, priceClass } = options;
  const isDelayed = priceClass === "delayed";
  const isOneMinute = tf === "1m";
  const effectiveLiveSymbol = isDelayed ? "" : liveSymbol;
  // Every timeframe listens to bar:{sym}:1m; higher ones fold it into their forming bucket.
  const liveBar = useLiveBar(effectiveLiveSymbol);
  const closedBars = useClosedBars(effectiveLiveSymbol);
  const bucket = useLiveBucketCandles({
    symbol,
    tf: isOneMinute ? null : tf,
    baseCandles: options.baseCandles,
    priceScale,
    liveBar,
    closedBars,
    timeZone,
    priceClass,
  });
  const oneMinute = useOneMinuteCandles({ ...options, liveBar, closedBars });
  return isOneMinute ? oneMinute : bucket;
}

function useOneMinuteCandles(
  options: UseLiveCandlesOptions & {
    readonly liveBar: LiveBarState | undefined;
    readonly closedBars: readonly Bar1m[];
  },
): LiveCandlesResult {
  const { symbol, tf, priceScale, liveBar, closedBars, priceClass } = options;
  const isOneMinute = tf === "1m" && priceClass !== "delayed";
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
