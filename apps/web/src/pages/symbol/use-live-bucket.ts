import { MARKET_TIME_ZONE, type Bar1m, type PriceClass } from "@gemtrade/contracts";
import { useEffect, useMemo, useState } from "react";

import type { ApiClient } from "../../api/client";
import { useApi } from "../../api/context";
import { toCandles, type Candle } from "../../chart-data";
import type { LiveBarState } from "../../realtime/market-store";
import { useRealtime } from "../../realtime/RealtimeProvider";
import { type BucketTimeframe, foldLiveBucket, priorDaysRange, vnDayStartMs } from "./live-bucket";
import { closedBarsToCandles, mergeGapFillCandles } from "./live-candle-merge";

const MINUTES_PER_DAY = 1440;
const MAX_DAYS_PER_MONTH = 31;

interface BucketSources {
  /** `${symbol}|${tf}|${dayStartMs}` the sources were fetched for. */
  readonly key: string;
  readonly minutes: readonly Candle[];
  readonly priorDays: readonly Candle[];
}

interface SourcesRequest {
  readonly symbol: string;
  readonly tf: BucketTimeframe;
  readonly dayStartMs: number;
  readonly timeZone: string;
}

/** REST 1m bars of the live market date plus, for 1W/1M, the bucket's earlier daily bars. */
async function fetchBucketSources(api: ApiClient, request: SourcesRequest): Promise<Omit<BucketSources, "key">> {
  const { symbol, tf, dayStartMs, timeZone } = request;
  const range = priorDaysRange(tf, dayStartMs, timeZone);
  const [minuteResponse, dailyResponse] = await Promise.all([
    api.getBars({ symbol, tf: "1m", from: String(dayStartMs), limit: MINUTES_PER_DAY }),
    range === null ? undefined : api.getBars({ symbol, tf: "1D", ...range, limit: MAX_DAYS_PER_MONTH }),
  ]);
  return {
    minutes: toCandles(minuteResponse.bars, minuteResponse.priceScale),
    priorDays: dailyResponse ? toCandles(dailyResponse.bars, dailyResponse.priceScale) : [],
  };
}

function latestMinuteMs(closedBars: readonly Bar1m[], liveBar: Bar1m | undefined): number | null {
  const times = [...closedBars.map((bar) => bar[0]), ...(liveBar ? [liveBar[0]] : [])];
  return times.length === 0 ? null : Math.max(...times);
}

function useReconnectGeneration(enabled: boolean): number {
  const { client } = useRealtime();
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (!client || !enabled) return;
    return client.onReconnect(() => setGeneration((previous) => previous + 1));
  }, [client, enabled]);
  return generation;
}

/** Loads the bucket's REST sources once per (symbol, tf, live VN date) and again after every reconnect. */
function useBucketSources(request: SourcesRequest | null): BucketSources | null {
  const api = useApi();
  const generation = useReconnectGeneration(request !== null);
  const [sources, setSources] = useState<BucketSources | null>(null);
  const symbol = request?.symbol;
  const tf = request?.tf;
  const dayStartMs = request?.dayStartMs;
  const timeZone = request?.timeZone;
  const key = request === null ? null : `${request.symbol}|${request.tf}|${request.dayStartMs}|${request.timeZone}`;

  useEffect(() => {
    if (key === null || symbol === undefined || tf === undefined || dayStartMs === undefined || timeZone === undefined) return;
    let current = true;
    // fire-and-forget: on failure the forming bucket stays as REST returned it until the next reconnect.
    fetchBucketSources(api, { symbol, tf, dayStartMs, timeZone })
      .then((loaded) => {
        if (current) setSources({ key, ...loaded });
      })
      .catch((error: unknown) => {
        console.warn(`live candles: loading the ${tf} bucket of ${symbol} failed`, error);
      });
    return () => {
      current = false;
    };
  }, [api, key, symbol, tf, dayStartMs, timeZone, generation]);

  // A reconnect refetch keeps showing the previous sources of the same day until the new ones land.
  return sources !== null && sources.key === key ? sources : null;
}

export interface LiveBucketOptions {
  readonly symbol: string;
  /** null for 1m, which merges live frames itself. */
  readonly tf: BucketTimeframe | null;
  readonly baseCandles: readonly Candle[] | undefined;
  readonly priceScale: number;
  readonly liveBar: LiveBarState | undefined;
  readonly closedBars: readonly Bar1m[];
  readonly timeZone?: string | undefined;
  readonly priceClass?: PriceClass | undefined;
}

interface FoldRequest {
  readonly tf: BucketTimeframe;
  readonly baseCandles: readonly Candle[];
  readonly sources: BucketSources;
  readonly liveMinutes: readonly Candle[];
  readonly timeZone: string;
}

function foldOnto({ tf, baseCandles, sources, liveMinutes, timeZone }: FoldRequest): Candle[] {
  const last = liveMinutes.at(-1);
  if (last === undefined) return [...baseCandles];
  return foldLiveBucket({
    tf,
    candles: baseCandles,
    minutes: mergeGapFillCandles(sources.minutes, liveMinutes),
    priorDays: sources.priorDays,
    liveMinuteMs: Number(last.time),
    timeZone,
  });
}

/**
 * Forming candle of 5m/15m/1h/1D/1W/1M (BR-23): the bucket holding the newest live 1m bar is rebuilt
 * from REST 1m bars of that exchange date plus the live bars, so it moves with every frame.
 */
export function useLiveBucketCandles(options: LiveBucketOptions) {
  const { symbol, tf, baseCandles, priceScale, liveBar, closedBars, timeZone = MARKET_TIME_ZONE.vn, priceClass } = options;
  const isDelayed = priceClass === "delayed";
  const liveMinuteMs = tf === null || isDelayed ? null : latestMinuteMs(closedBars, liveBar?.b);
  const dayStartMs = liveMinuteMs === null ? null : vnDayStartMs(liveMinuteMs, timeZone);
  const request = useMemo(
    () => (tf === null || dayStartMs === null ? null : { symbol, tf, dayStartMs, timeZone }),
    [symbol, tf, dayStartMs, timeZone],
  );
  const sources = useBucketSources(request);
  const closedMinutes = useMemo(() => closedBarsToCandles(closedBars, priceScale), [closedBars, priceScale]);

  const indicatorCandles = useMemo(() => {
    if (!baseCandles || tf === null || sources === null || isDelayed) return baseCandles ? [...baseCandles] : undefined;
    return foldOnto({ tf, baseCandles, sources, liveMinutes: closedMinutes, timeZone });
  }, [baseCandles, tf, sources, isDelayed, closedMinutes, timeZone]);

  const candles = useMemo(() => {
    if (!baseCandles || tf === null || sources === null || isDelayed) return baseCandles ? [...baseCandles] : undefined;
    const liveMinutes = liveBar
      ? mergeGapFillCandles(closedMinutes, closedBarsToCandles([liveBar.b], priceScale))
      : closedMinutes;
    return foldOnto({ tf, baseCandles, sources, liveMinutes, timeZone });
  }, [baseCandles, tf, sources, isDelayed, closedMinutes, liveBar, priceScale, timeZone]);

  return { candles, indicatorCandles };
}
