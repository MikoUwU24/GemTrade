import type { Bar1m } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import type { Candle } from "../../chart-data";
import { createMarketStore } from "../../realtime/market-store";
import {
  closedBarsToCandles,
  firstLiveTimeAfter,
  gapFillFrom,
  hasMinuteGap,
  mergeGapFillCandles,
  mergeLiveBar,
} from "./use-live-candles";

const T1 = 1_763_950_500_000;
const T2 = 1_763_950_560_000;
const T0 = 1_763_950_440_000;
const OPEN_PX = 100_000;
const HIGH_PX = 101_000;
const LOW_PX = 99_500;
const CLOSE_PX = 100_500;
const UPDATED_HIGH = 102_000;
const UPDATED_CLOSE = 101_500;
const VOL_1 = 5000;
const VOL_2 = 8000;
const TWO_CANDLES = 2;

const INITIAL_CANDLES: readonly Candle[] = [
  {
    time: String(T1),
    open: OPEN_PX,
    high: HIGH_PX,
    low: LOW_PX,
    close: CLOSE_PX,
    volume: VOL_1,
  },
];

describe("mergeLiveBar and gapFillFrom", () => {
  it("replaces the last candle when t matches, appends when t is newer, and ignores when t is older", () => {
    const sameBar: Bar1m = [T1, OPEN_PX, UPDATED_HIGH, LOW_PX, UPDATED_CLOSE, VOL_2];
    const replaced = mergeLiveBar(INITIAL_CANDLES, sameBar, true);
    expect(replaced).toHaveLength(1);
    expect(replaced[0]?.high).toBe(UPDATED_HIGH);
    expect(replaced[0]?.close).toBe(UPDATED_CLOSE);
    expect(replaced[0]?.volume).toBe(VOL_2);

    const newerBar: Bar1m = [T2, UPDATED_CLOSE, UPDATED_HIGH, UPDATED_CLOSE, UPDATED_HIGH, VOL_1];
    const appended = mergeLiveBar(replaced, newerBar, false);
    expect(appended).toHaveLength(TWO_CANDLES);
    expect(appended[1]?.time).toBe(String(T2));

    const olderBar: Bar1m = [T0, OPEN_PX, HIGH_PX, LOW_PX, CLOSE_PX, VOL_1];
    const ignored = mergeLiveBar(appended, olderBar, true);
    expect(ignored).toHaveLength(TWO_CANDLES);
    expect(ignored[0]?.time).toBe(String(T1));
    expect(ignored[1]?.time).toBe(String(T2));
  });

  it("extracts the last candle timestamp for reconnect gap-fill and merges without duplicate t (Review Focus 4)", () => {
    expect(gapFillFrom([])).toBeNull();
    expect(gapFillFrom(INITIAL_CANDLES)).toBe(T1);

    const gapCandles: readonly Candle[] = [
      {
        time: String(T1),
        open: OPEN_PX,
        high: UPDATED_HIGH,
        low: LOW_PX,
        close: UPDATED_CLOSE,
        volume: VOL_2,
      },
      {
        time: String(T2),
        open: UPDATED_CLOSE,
        high: UPDATED_HIGH,
        low: UPDATED_CLOSE,
        close: UPDATED_HIGH,
        volume: VOL_1,
      },
    ];
    const merged = mergeGapFillCandles(INITIAL_CANDLES, gapCandles);
    expect(merged).toHaveLength(TWO_CANDLES);
    expect(merged.map((candle) => candle.time)).toEqual([String(T1), String(T2)]);
    expect(merged[0]?.close).toBe(UPDATED_CLOSE);
  });
});

const T3 = 1_763_950_620_000;
const T4 = 1_763_950_680_000;
const THREE_CANDLES = 3;

describe("closed live bars (N-I2)", () => {
  it("keeps a bar whose closed frame was coalesced away once the next minute's partial frame arrives", () => {
    const store = createMarketStore();
    const barT1Partial: Bar1m = [T1, OPEN_PX, UPDATED_HIGH, LOW_PX, UPDATED_CLOSE, VOL_2];
    const barT2Partial: Bar1m = [T2, UPDATED_CLOSE, UPDATED_HIGH, UPDATED_CLOSE, UPDATED_HIGH, VOL_1];
    store.applyBar("bar:FPT:1m", barT1Partial, false);
    expect(store.getClosedBars("FPT")).toEqual([]);
    store.applyBar("bar:FPT:1m", barT2Partial, false);
    expect(store.getClosedBars("FPT")).toEqual([barT1Partial]);

    const candles = mergeLiveBar(
      mergeGapFillCandles(INITIAL_CANDLES, closedBarsToCandles(store.getClosedBars("FPT"), 0)),
      barT2Partial,
      false,
    );
    expect(candles.map((candle) => candle.time)).toEqual([String(T1), String(T2)]);
    expect(candles[0]?.close).toBe(UPDATED_CLOSE);
  });

  it("merges closed bars received before the REST load resolved", () => {
    const store = createMarketStore();
    const barT2Closed: Bar1m = [T2, UPDATED_CLOSE, UPDATED_HIGH, UPDATED_CLOSE, UPDATED_HIGH, VOL_1];
    store.applyBar("bar:FPT:1m", barT2Closed, true);
    const restLoadedLater: readonly Candle[] = INITIAL_CANDLES;
    const merged = mergeGapFillCandles(restLoadedLater, closedBarsToCandles(store.getClosedBars("FPT"), 0));
    expect(merged.map((candle) => candle.time)).toEqual([String(T1), String(T2)]);
  });

  it("asks for a gap-fill when the first live bar is more than one minute after the last REST bar", () => {
    const liveT4: Bar1m = [T4, OPEN_PX, HIGH_PX, LOW_PX, CLOSE_PX, VOL_1];
    const firstLive = firstLiveTimeAfter([], liveT4, T1);
    expect(firstLive).toBe(T4);
    expect(hasMinuteGap(T1, T4)).toBe(true);
    expect(hasMinuteGap(T1, T2)).toBe(false);
    expect(firstLiveTimeAfter([[T0, OPEN_PX, HIGH_PX, LOW_PX, CLOSE_PX, VOL_1]], undefined, T1)).toBeNull();

    const gapFilled = mergeGapFillCandles(INITIAL_CANDLES, [
      { time: String(T2), open: OPEN_PX, high: HIGH_PX, low: LOW_PX, close: CLOSE_PX, volume: VOL_1 },
      { time: String(T3), open: OPEN_PX, high: HIGH_PX, low: LOW_PX, close: CLOSE_PX, volume: VOL_1 },
    ]);
    expect(gapFilled).toHaveLength(THREE_CANDLES);
  });
});
