import { expect, it } from "vitest";

import { toPercentSeries } from "./compare";

const candles = [
  { time: "2030-03-04", open: 20, high: 20, low: 20, close: 20, volume: 100 },
  { time: "2030-03-05", open: 40, high: 40, low: 40, close: 40, volume: 100 },
  { time: "2030-03-06", open: 30, high: 30, low: 30, close: 30, volume: 100 },
];
const UP_HALF = 0.5;
const DOWN_HALF = -0.5;
const DOWN_QUARTER = -0.25;

it("rebases the visible chart at the first candle at or after the viewport", () => {
  expect(toPercentSeries(candles, "2030-03-04").map(({ value }) => value)).toEqual([0, 1, UP_HALF]);
  expect(toPercentSeries(candles, "2030-03-05").map(({ value }) => value)).toEqual([DOWN_HALF, 0, DOWN_QUARTER]);
  expect(toPercentSeries(candles, "2030-03-07")).toEqual([]);
});
