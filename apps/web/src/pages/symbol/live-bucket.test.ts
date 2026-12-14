import { describe, expect, it } from "vitest";

import type { Candle } from "../../chart-data";
import { aggregateCandles, bucketKey, foldLiveBucket, priorDaysRange, vnDayStartMs } from "./live-bucket";

/** Epoch ms of a wall-clock time in Vietnam (UTC+7). */
const vn = (localIso: string): number => Date.parse(`${localIso}+07:00`);
const key = (localIso: string): string => String(vn(localIso));

type Ohlcv = Omit<Candle, "time">;
const minute = (localIso: string, ohlcv: Ohlcv): Candle => ({ time: key(localIso), ...ohlcv });
const day = (date: string, ohlcv: Ohlcv): Candle => ({ time: date, ...ohlcv });

const MONDAY = "2026-11-23";
const TUESDAY = "2026-11-24";
const NEXT_MONDAY = "2026-11-30";
const DECEMBER_FIRST = "2026-12-01";
const AT_0900 = `${MONDAY}T09:00:00`;
const AT_0905 = `${MONDAY}T09:05:00`;
const AT_0906 = `${MONDAY}T09:06:00`;
const AT_1129 = `${MONDAY}T11:29:00`;
const AT_1300 = `${MONDAY}T13:00:00`;
const AT_1440 = `${MONDAY}T14:40:00`;
const AT_1444 = `${MONDAY}T14:44:00`;
const AT_1445 = `${MONDAY}T14:45:00`;

describe("bucketKey intraday", () => {
  it("aligns 5m/15m/1h to the hour like time_bucket on ohlcv_1m, keyed by epoch ms", () => {
    expect(bucketKey("5m", vn(AT_0900))).toBe(key(AT_0900));
    expect(bucketKey("5m", vn(`${MONDAY}T09:04:00`))).toBe(key(AT_0900));
    expect(bucketKey("15m", vn(`${MONDAY}T09:14:00`))).toBe(key(AT_0900));
    expect(bucketKey("1h", vn(`${MONDAY}T09:59:00`))).toBe(key(AT_0900));
  });

  it("closes the morning at the 11:30 lunch break and reopens on the 13:00 boundary", () => {
    expect(bucketKey("5m", vn(AT_1129))).toBe(key(`${MONDAY}T11:25:00`));
    expect(bucketKey("15m", vn(AT_1129))).toBe(key(`${MONDAY}T11:15:00`));
    expect(bucketKey("1h", vn(AT_1129))).toBe(key(`${MONDAY}T11:00:00`));
    expect(bucketKey("5m", vn(AT_1300))).toBe(key(AT_1300));
    expect(bucketKey("1h", vn(AT_1300))).toBe(key(AT_1300));
  });

  it("puts the 14:45 ATC bar in its own 5m/15m bucket and in the 14:00 hour", () => {
    expect(bucketKey("5m", vn(AT_1444))).toBe(key(AT_1440));
    expect(bucketKey("5m", vn(AT_1445))).toBe(key(AT_1445));
    expect(bucketKey("15m", vn(AT_1444))).toBe(key(`${MONDAY}T14:30:00`));
    expect(bucketKey("15m", vn(AT_1445))).toBe(key(AT_1445));
    expect(bucketKey("1h", vn(AT_1445))).toBe(key(`${MONDAY}T14:00:00`));
  });
});

describe("bucketKey daily", () => {
  it("keys 1D by the VN trading date, also just after VN midnight (still the previous UTC day)", () => {
    expect(bucketKey("1D", vn(AT_0900))).toBe(MONDAY);
    expect(bucketKey("1D", vn(`${TUESDAY}T00:30:00`))).toBe(TUESDAY);
    expect(bucketKey("1D", vn(`${MONDAY}T23:59:00`))).toBe(MONDAY);
  });

  it("keys 1W by the ISO week's Monday and rolls over on Monday", () => {
    expect(bucketKey("1W", vn(AT_0900))).toBe(MONDAY);
    expect(bucketKey("1W", vn("2026-11-27T14:45:00"))).toBe(MONDAY);
    expect(bucketKey("1W", vn("2026-11-29T10:00:00"))).toBe(MONDAY);
    expect(bucketKey("1W", vn(`${NEXT_MONDAY}T00:10:00`))).toBe(NEXT_MONDAY);
  });

  it("keys 1M by the calendar month's first day and rolls over on the 1st", () => {
    expect(bucketKey("1M", vn(`${NEXT_MONDAY}T14:45:00`))).toBe("2026-11-01");
    expect(bucketKey("1M", vn(`${DECEMBER_FIRST}T00:05:00`))).toBe(DECEMBER_FIRST);
    expect(bucketKey("1M", vn("2027-01-04T09:00:00"))).toBe("2027-01-01");
  });
});

describe("vnDayStartMs and priorDaysRange", () => {
  it("returns VN midnight of the minute's trading date", () => {
    expect(vnDayStartMs(vn(AT_1445))).toBe(vn(`${MONDAY}T00:00:00`));
    expect(vnDayStartMs(vn(`${TUESDAY}T00:30:00`))).toBe(vn(`${TUESDAY}T00:00:00`));
  });

  it("asks for the bucket's days before the live date for 1W/1M, and nothing on its first day or for other tfs", () => {
    const thursday = vn("2026-11-26T10:00:00");
    expect(priorDaysRange("1W", thursday)).toEqual({ from: MONDAY, to: "2026-11-25" });
    expect(priorDaysRange("1M", vn("2026-12-03T10:00:00"))).toEqual({ from: DECEMBER_FIRST, to: "2026-12-02" });
    expect(priorDaysRange("1W", vn(AT_0900))).toBeNull();
    expect(priorDaysRange("1M", vn(`${DECEMBER_FIRST}T10:00:00`))).toBeNull();
    expect(priorDaysRange("1D", thursday)).toBeNull();
    expect(priorDaysRange("5m", thursday)).toBeNull();
  });
});

describe("aggregateCandles", () => {
  it("takes the first open, max high, min low, last close and summed volume", () => {
    const parts = [
      minute(AT_0900, { open: 100, high: 105, low: 99, close: 104, volume: 10 }),
      minute(`${MONDAY}T09:01:00`, { open: 104, high: 108, low: 103, close: 106, volume: 20 }),
      minute(`${MONDAY}T09:02:00`, { open: 106, high: 107, low: 97, close: 98, volume: 5 }),
    ];
    expect(aggregateCandles("B", parts)).toEqual({ time: "B", open: 100, high: 108, low: 97, close: 98, volume: 35 });
    expect(aggregateCandles("B", [])).toBeUndefined();
  });
});

const REST_5M: readonly Candle[] = [
  minute(AT_0900, { open: 100, high: 101, low: 99, close: 100, volume: 50 }),
  minute(AT_0905, { open: 100, high: 102, low: 100, close: 101, volume: 30 }),
];

describe("foldLiveBucket intraday", () => {
  it("replaces the REST bucket with the aggregate of its 1m bars, live frame included", () => {
    const minutes = [
      minute(AT_0905, { open: 100, high: 102, low: 100, close: 101, volume: 30 }),
      minute(AT_0906, { open: 101, high: 104, low: 101, close: 103, volume: 12 }),
    ];
    const folded = foldLiveBucket({ tf: "5m", candles: REST_5M, minutes, priorDays: [], liveMinuteMs: vn(AT_0906) });
    expect(folded).toEqual([REST_5M[0], minute(AT_0905, { open: 100, high: 104, low: 100, close: 103, volume: 42 })]);
  });

  it("appends a new bucket when the 1m bar crosses the boundary", () => {
    const crossing = `${MONDAY}T09:10:00`;
    const minutes = [
      minute(`${MONDAY}T09:09:00`, { open: 101, high: 101, low: 101, close: 101, volume: 4 }),
      minute(crossing, { open: 101, high: 106, low: 101, close: 105, volume: 7 }),
    ];
    const folded = foldLiveBucket({ tf: "5m", candles: REST_5M, minutes, priorDays: [], liveMinuteMs: vn(crossing) });
    expect(folded).toEqual([...REST_5M, minute(crossing, { open: 101, high: 106, low: 101, close: 105, volume: 7 })]);
  });

  it("opens a partial first bucket at the first 1m bar it has", () => {
    const midBucket = `${MONDAY}T09:12:00`;
    const minutes = [minute(midBucket, { open: 110, high: 111, low: 109, close: 110, volume: 3 })];
    const folded = foldLiveBucket({ tf: "15m", candles: [], minutes, priorDays: [], liveMinuteMs: vn(midBucket) });
    expect(folded).toEqual([minute(AT_0900, { open: 110, high: 111, low: 109, close: 110, volume: 3 })]);
  });

  it("ignores 1m bars after the live minute (replay of a day already stored) and buckets older than REST's last", () => {
    const atLive = { open: 100, high: 100, low: 100, close: 100, volume: 1 };
    const minutes = [minute(AT_0905, atLive), minute(AT_0906, { open: 120, high: 120, low: 120, close: 120, volume: 99 })];
    const upToLive = foldLiveBucket({ tf: "5m", candles: REST_5M, minutes, priorDays: [], liveMinuteMs: vn(AT_0905) });
    expect(upToLive.at(-1)).toEqual(minute(AT_0905, atLive));

    const older = `${MONDAY}T09:01:00`;
    const stale = foldLiveBucket({
      tf: "5m",
      candles: REST_5M,
      minutes: [minute(older, atLive)],
      priorDays: [],
      liveMinuteMs: vn(older),
    });
    expect(stale).toEqual(REST_5M);
  });
});

describe("foldLiveBucket daily", () => {
  it("builds today's 1D candle from today's 1m bars only, replacing a REST row for the same date", () => {
    const friday = day("2026-11-20", { open: 95, high: 95, low: 95, close: 95, volume: 1000 });
    const restDaily = [friday, day(MONDAY, { open: 99, high: 99, low: 99, close: 99, volume: 5000 })];
    const minutes = [
      minute("2026-11-20T14:45:00", { open: 95, high: 95, low: 95, close: 95, volume: 77 }),
      minute(`${MONDAY}T09:15:00`, { open: 96, high: 98, low: 96, close: 97, volume: 10 }),
      minute(AT_1129, { open: 97, high: 99, low: 94, close: 95, volume: 20 }),
    ];
    const folded = foldLiveBucket({ tf: "1D", candles: restDaily, minutes, priorDays: [], liveMinuteMs: vn(AT_1129) });
    expect(folded).toEqual([friday, day(MONDAY, { open: 96, high: 99, low: 94, close: 95, volume: 30 })]);
  });

  it("starts a 1W bucket from the week's earlier daily bars and folds today's 1m bars on top", () => {
    const lastWeek = day("2026-11-16", { open: 90, high: 90, low: 90, close: 90, volume: 900 });
    const restWeekly = [lastWeek, day(MONDAY, { open: 92, high: 92, low: 92, close: 92, volume: 300 })];
    const priorDays = [
      day(MONDAY, { open: 91, high: 93, low: 90, close: 92, volume: 100 }),
      day(TUESDAY, { open: 92, high: 94, low: 91, close: 93, volume: 200 }),
    ];
    const live = "2026-11-25T09:00:00";
    const minutes = [minute(live, { open: 93, high: 97, low: 93, close: 96, volume: 40 })];
    const folded = foldLiveBucket({ tf: "1W", candles: restWeekly, minutes, priorDays, liveMinuteMs: vn(live) });
    expect(folded).toEqual([lastWeek, day(MONDAY, { open: 91, high: 97, low: 90, close: 96, volume: 340 })]);
  });

  it("starts a new 1M candle on the 1st, without last month's days", () => {
    const november = day("2026-11-01", { open: 90, high: 90, low: 90, close: 90, volume: 9000 });
    const priorDays = [day(NEXT_MONDAY, { open: 91, high: 91, low: 91, close: 91, volume: 100 })];
    const live = `${DECEMBER_FIRST}T09:00:00`;
    const firstBar = { open: 92, high: 92, low: 92, close: 92, volume: 5 };
    const folded = foldLiveBucket({
      tf: "1M",
      candles: [november],
      minutes: [minute(live, firstBar)],
      priorDays,
      liveMinuteMs: vn(live),
    });
    expect(folded).toEqual([november, day(DECEMBER_FIRST, firstBar)]);
  });
});

describe("live-bucket America/New_York DST", () => {
  it("buckets daily bars and day starts in America/New_York across the 2027-03-14 DST change", () => {
    const ny = "America/New_York";
    const beforeEdtMidnightMs = Date.parse("2027-03-15T03:59:00Z"); // 2027-03-14 23:59 EDT
    const afterEdtMidnightMs = Date.parse("2027-03-15T04:01:00Z"); // 2027-03-15 00:01 EDT
    expect(bucketKey("1D", beforeEdtMidnightMs, ny)).toBe("2027-03-14");
    expect(bucketKey("1D", afterEdtMidnightMs, ny)).toBe("2027-03-15");
    expect(vnDayStartMs(Date.parse("2027-03-14T06:59:00Z"), ny)).toBe(Date.parse("2027-03-14T05:00:00Z"));
    expect(vnDayStartMs(afterEdtMidnightMs, ny)).toBe(Date.parse("2027-03-15T04:00:00Z"));
    expect(priorDaysRange("1W", afterEdtMidnightMs, ny)).toBeNull();
    const tuesdayEdtMs = Date.parse("2027-03-16T13:30:00Z"); // Tuesday 09:30 EDT
    expect(priorDaysRange("1W", tuesdayEdtMs, ny)).toEqual({ from: "2027-03-15", to: "2027-03-15" });
    const folded = foldLiveBucket({
      tf: "1D",
      candles: [],
      minutes: [{ time: String(beforeEdtMidnightMs), open: 100, high: 105, low: 99, close: 104, volume: 10 }],
      priorDays: [],
      liveMinuteMs: beforeEdtMidnightMs,
      timeZone: ny,
    });
    expect(folded).toEqual([{ time: "2027-03-14", open: 100, high: 105, low: 99, close: 104, volume: 10 }]);
  });
});
