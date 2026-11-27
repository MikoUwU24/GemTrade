import type { Bar1m } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import type { Candle } from "../../chart-data";
import { accumulateClosedBars, gapFillFrom, mergeGapFillCandles, mergeLiveBar, shouldRecomputeIndicators } from "./use-live-candles";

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

describe("shouldRecomputeIndicators and accumulateClosedBars", () => {
  it("recomputes indicators only when a 1m live bar is closed, not on every unclosed frame", () => {
    expect(shouldRecomputeIndicators("1m", { closed: false })).toBe(false);
    expect(shouldRecomputeIndicators("1m", { closed: true })).toBe(true);
    expect(shouldRecomputeIndicators("1D", { closed: true })).toBe(false);
  });

  it("retains closed 1m live bars when the next minute opens so completed bars never vanish", () => {
    const barT1Closed: Bar1m = [T1, OPEN_PX, UPDATED_HIGH, LOW_PX, UPDATED_CLOSE, VOL_2];
    const barT2Open: Bar1m = [T2, UPDATED_CLOSE, UPDATED_HIGH, UPDATED_CLOSE, UPDATED_HIGH, VOL_1];
    const afterT1Close = accumulateClosedBars(INITIAL_CANDLES, { b: barT1Closed, closed: true }, 0);
    const withT2Open = mergeLiveBar(afterT1Close, barT2Open, false);
    expect(withT2Open).toHaveLength(TWO_CANDLES);
    expect(withT2Open[0]?.time).toBe(String(T1));
    expect(withT2Open[0]?.close).toBe(UPDATED_CLOSE);
    expect(withT2Open[1]?.time).toBe(String(T2));
  });
});
