import { describe, expect, it } from "vitest";

import { bucketFills } from "./fill-markers";

const candles = [
  { time: "2030-03-04", open: 25, high: 26, low: 24, close: 25.1, volume: 1_000 },
  { time: "2030-03-05", open: 25.1, high: 26, low: 25, close: 25.5, volume: 1_100 },
];
const PRICE_SCALE = 2;

describe("bucketFills", () => {
  it("merges two buy fills inside one daily candle with weighted average", () => {
    const markers = bucketFills([
      { barTs: "2030-03-04T03:05:00.000Z", side: "buy", quantity: 100, avgPrice: 2_500 },
      { barTs: "2030-03-04T03:06:00.000Z", side: "buy", quantity: 200, avgPrice: 2_515 },
    ], candles, PRICE_SCALE);
    expect(markers).toEqual([expect.objectContaining({ time: "2030-03-04", shape: "arrowUp", position: "below", text: "Mua 300 @ 25,10" })]);
  });

  it("drops a fill before the first candle", () => {
    expect(bucketFills([{ barTs: "2030-03-03T03:05:00.000Z", side: "buy", quantity: 100, avgPrice: 2_500 }], candles, PRICE_SCALE)).toEqual([]);
  });

  it("buckets intraday fills by epoch-ms candle boundaries", () => {
    const first = String(Date.parse("2030-03-04T02:00:00.000Z"));
    const second = String(Date.parse("2030-03-04T02:05:00.000Z"));
    const intraday = candles.map((candle, index) => ({ ...candle, time: index === 0 ? first : second }));
    const markers = bucketFills([
      { barTs: "2030-03-04T01:59:00.000Z", side: "buy", quantity: 100, avgPrice: 2_500 },
      { barTs: "2030-03-04T02:01:00.000Z", side: "buy", quantity: 100, avgPrice: 2_500 },
      { barTs: "2030-03-04T02:06:00.000Z", side: "sell", quantity: 100, avgPrice: 2_515 },
    ], intraday, PRICE_SCALE);
    expect(markers.map((marker) => marker.time)).toEqual([first, second]);
    expect(markers.map((marker) => marker.shape)).toEqual(["arrowUp", "arrowDown"]);
  });
});
