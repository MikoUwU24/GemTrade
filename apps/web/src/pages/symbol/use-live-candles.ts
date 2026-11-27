import type { Bar1m, Timeframe } from "@gemtrade/contracts";
import { useEffect, useMemo, useRef, useState } from "react";

import { useApi } from "../../api/context";
import { toCandles, type Candle } from "../../chart-data";
import { useRealtime } from "../../realtime/RealtimeProvider";
import { useLiveBar } from "../../realtime/use-live-bar";

const DECIMAL_BASE = 10;
const DIGITS_PATTERN = /^\d+$/;
const GAP_FILL_LIMIT = 500;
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

export interface UseLiveCandlesOptions {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly baseCandles: readonly Candle[] | undefined;
  readonly priceScale: number;
}

export interface LiveCandlesResult {
  readonly candles: Candle[] | undefined;
  readonly indicatorCandles: Candle[] | undefined;
}

export function shouldRecomputeIndicators(tf: Timeframe, liveBar: { readonly closed: boolean } | undefined): boolean {
  return tf === "1m" && liveBar !== undefined && liveBar.closed;
}

export function useLiveCandles({
  symbol,
  tf,
  baseCandles,
  priceScale,
}: UseLiveCandlesOptions): LiveCandlesResult {
  const isOneMinute = tf === "1m";
  const api = useApi();
  const { client } = useRealtime();
  const liveBar = useLiveBar(symbol, isOneMinute);
  const [gapCandles, setGapCandles] = useState<readonly Candle[]>([]);
  const latestCandlesReference = useRef<readonly Candle[]>([]);

  useEffect(() => {
    setGapCandles([]);
  }, [symbol, tf]);

  const mergedBase = useMemo(() => {
    if (!baseCandles) return undefined;
    return isOneMinute ? mergeGapFillCandles(baseCandles, gapCandles) : [...baseCandles];
  }, [baseCandles, gapCandles, isOneMinute]);

  const candles = useMemo(() => {
    if (!mergedBase) return undefined;
    if (!isOneMinute || !liveBar) return mergedBase;
    return mergeLiveBar(mergedBase, liveBar.b, { closed: liveBar.closed, priceScale });
  }, [mergedBase, isOneMinute, liveBar, priceScale]);

  const indicatorCandles = useMemo(() => {
    if (!mergedBase) return undefined;
    if (!shouldRecomputeIndicators(tf, liveBar) || !liveBar) return mergedBase;
    return mergeLiveBar(mergedBase, liveBar.b, { closed: true, priceScale });
  }, [mergedBase, tf, liveBar, priceScale]);

  useEffect(() => {
    latestCandlesReference.current = candles ?? [];
  }, [candles]);

  useEffect(() => {
    if (!client || !isOneMinute) return;
    return client.onReconnect(() => {
      const from = gapFillFrom(latestCandlesReference.current);
      if (from === null) return;
      void api
        .getBars({ symbol, tf: "1m", from: String(from), limit: GAP_FILL_LIMIT })
        .then((response) => {
          setGapCandles((previous) =>
            mergeGapFillCandles(previous, toCandles(response.bars, response.priceScale)),
          );
        })
        .catch(() => undefined);
    });
  }, [api, client, isOneMinute, symbol]);

  return { candles, indicatorCandles };
}
