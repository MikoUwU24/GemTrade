import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Bar, IndicatorParams } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { barsLimit, computeOverlay, formatInd, paneFor, parseInd, toCandles, type Candle } from "./index";

const FIXTURE_PATH = join(
  import.meta.dirname,
  "../../../../packages/contracts/fixtures/indicators/rsi.json",
);
const TOLERANCE = 1e-6;
const PRICE_SCALE = 2;
const DATE_WIDTH = 2;
const INDEX_WIDTH = 4;
const HIGH_OFFSET = 2;
const SHORT_HISTORY = 30;
const SMA_PERIOD = 20;
const SMA_VISIBLE_POINTS = 11;
const LONG_SMA_PERIOD = 200;
const SMA_LINE_LIMIT = 5;
const SMA_ATTEMPTS = 6;
const SMA_FIRST_PERIOD = 5;
const VOLUME_BASE = 100;
const BASE_LIMIT = 1000;
// BR-24: 1000 visible bars plus historyBars (410 for MACD 12/26/9, 2443 for EMA 200).
const MACD_LIMIT = 1410;
const TWO_SMOOTHED_LIMIT = 3443;
const CLOSE_INTEGER = 168879;
const CLOSE_SCALED = 1688.79;
const OPEN_INTEGER = 168000;
const HIGH_INTEGER = 169000;
const LOW_INTEGER = 167000;
const OPEN_SCALED = 1680;
const HIGH_SCALED = 1690;
const LOW_SCALED = 1670;
const BAR_VOLUME = 5;
const BOLLINGER_PERIOD = 20;
const BOLLINGER_K = 2;
const RSI_PERIOD = 14;
const MACD_FAST = 12;
const MACD_SLOW = 26;
const MACD_SIGNAL = 9;

function makeCandles(count: number): Candle[] {
  return Array.from({ length: count }, (_, index) => ({
    time: `2024-01-${String(index + 1).padStart(DATE_WIDTH, "0")}`,
    open: index + 1,
    high: index + HIGH_OFFSET,
    low: index,
    close: index + 1,
    volume: VOLUME_BASE + index,
  }));
}

describe("toCandles", () => {
  it("divides integer prices by 10^priceScale", () => {
    const bar: Bar = { time: "2024-01-02", open: OPEN_INTEGER, high: HIGH_INTEGER, low: LOW_INTEGER, close: CLOSE_INTEGER, volume: BAR_VOLUME };
    expect(toCandles([bar], PRICE_SCALE)[0]).toEqual({
      time: "2024-01-02", open: OPEN_SCALED, high: HIGH_SCALED, low: LOW_SCALED, close: CLOSE_SCALED, volume: BAR_VOLUME,
    });
  });
});

describe("computeOverlay", () => {
  it("hides warm-up points: sma20 over 30 candles has 11 points starting at candle 20", () => {
    const candles = makeCandles(SHORT_HISTORY);
    const points = computeOverlay({ id: "sma", n: SMA_PERIOD }, candles).outputs.value;
    expect(points).toHaveLength(SMA_VISIBLE_POINTS);
    expect(points?.[0]?.time).toBe(candles[SMA_PERIOD - 1]?.time);
  });

  it("returns no points when history is shorter than warm-up", () => {
    expect(computeOverlay({ id: "sma", n: LONG_SMA_PERIOD }, makeCandles(SHORT_HISTORY)).outputs.value).toEqual([]);
  });

  it("matches the rsi golden case after warm-up", () => {
    const golden = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as {
      cases: { name: string; params: { n: number }; input: { close: number[] }; expected: { value: (number | null)[] } }[];
    };
    const found = golden.cases.find((entry) => entry.name === "synthetic-400-14");
    if (!found) throw new Error("fixture case synthetic-400-14 missing");
    const candles = found.input.close.map((close, index) => ({
      time: `t${String(index).padStart(INDEX_WIDTH, "0")}`, open: close, high: close, low: close, close, volume: close,
    }));
    const points = computeOverlay({ id: "rsi", n: found.params.n }, candles).outputs.value ?? [];
    expect(points.length).toBeGreaterThan(0);
    for (const point of points) {
      const index = candles.findIndex((candle) => candle.time === point.time);
      const expected = found.expected.value[index] as number;
      expect(Math.abs(point.value - expected)).toBeLessThanOrEqual(TOLERANCE * Math.max(1, Math.abs(expected)));
    }
  });
});

describe("paneFor", () => {
  it("maps indicators to panes", () => {
    expect(paneFor("sma")).toBe("price");
    expect(paneFor("bollinger")).toBe("price");
    expect(paneFor("volumeMa")).toBe("volume");
    expect(paneFor("rsi")).toBe("own");
  });
});

describe("parseInd / formatInd", () => {
  it("skips invalid and duplicate entries", () => {
    expect(parseInd("bollinger:20:2,rsi:14,rsi:7,foo:1,rsi:999")).toEqual([
      { id: "bollinger", n: BOLLINGER_PERIOD, k: BOLLINGER_K },
      { id: "rsi", n: RSI_PERIOD },
    ]);
  });

  it("keeps the first 5 sma lines", () => {
    const raw = Array.from({ length: SMA_ATTEMPTS }, (_, index) => `sma:${index + SMA_FIRST_PERIOD}`).join(",");
    expect(parseInd(raw)).toHaveLength(SMA_LINE_LIMIT);
  });

  it("handles undefined and garbage", () => {
    expect(parseInd(undefined)).toEqual([]);
    expect(parseInd("sma:abc,macd:26:12:9")).toEqual([]);
  });

  it("round-trips", () => {
    const raw = "sma:20,sma:50,macd:12:26:9,bollinger:20:2";
    expect(formatInd(parseInd(raw))).toBe(raw);
    expect(formatInd(parseInd(formatInd(parseInd(raw))))).toBe(raw);
  });
});

describe("barsLimit", () => {
  const macd: IndicatorParams = { id: "macd", fast: MACD_FAST, slow: MACD_SLOW, signal: MACD_SIGNAL };
  it("is 1000 with no indicators", () => expect(barsLimit([])).toBe(BASE_LIMIT));
  it("adds the history the slowest indicator needs to match its full-history value", () => expect(barsLimit([macd])).toBe(MACD_LIMIT));
  it("uses the largest history", () => {
    expect(barsLimit([{ id: "sma", n: LONG_SMA_PERIOD }, { id: "ema", n: LONG_SMA_PERIOD }])).toBe(TWO_SMOOTHED_LIMIT);
    expect(barsLimit([{ id: "ema", n: LONG_SMA_PERIOD }])).toBe(TWO_SMOOTHED_LIMIT);
  });
});
