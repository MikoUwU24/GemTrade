import { expect, it } from "vitest";

import type { Candle } from "./candles";
import { toHeikinAshi } from "./heikin-ashi";

const real: Candle[] = [
  { time: "2030-03-04", open: 20, high: 24, low: 18, close: 22, volume: 100 },
  { time: "2030-03-05", open: 23, high: 27, low: 22, close: 24, volume: 200 },
  { time: "2030-03-06", open: 23, high: 24, low: 18, close: 19, volume: 300 },
];

it("computes the three HA candles with a seed from the first open and close", () => {
  expect(toHeikinAshi(real)).toEqual([
    { ...real[0], open: 21, high: 24, low: 18, close: 21 },
    { ...real[1], open: 21, high: 27, low: 21, close: 24 },
    { ...real[2], open: 22.5, high: 24, low: 18, close: 21 },
  ]);
});

it("preserves every price envelope and leaves real candles untouched", () => {
  const input = real.map((candle) => Object.freeze({ ...candle }));
  const snapshot = structuredClone(input);
  for (const candle of toHeikinAshi(input)) {
    expect(candle.high).toBeGreaterThanOrEqual(Math.max(candle.open, candle.close));
    expect(candle.low).toBeLessThanOrEqual(Math.min(candle.open, candle.close));
  }
  expect(input).toEqual(snapshot);
});
