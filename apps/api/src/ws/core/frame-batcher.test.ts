import type { BarEvent, Quote } from "@gemtrade/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { FrameBatcher } from "./frame-batcher.js";

const BASE_PX = 100_000;
const BAND_OFFSET = 7000;
const VOL_MULTIPLIER = 10;
const CHANGE_PCT = 1.25;
const QUOTE_COUNT = 50;
const ONE_SECOND_MS = 1000;
const HALF_SECOND_MS = 500;
const BAR_START_MS = 1_763_620_200_000;
const BAR_VOL = 1000;
const FPT_BAR_CHANNEL = "bar:FPT:1m";
const STEP_A = 10;
const STEP_B = 20;
const STEP_C = 30;
const STEP_D = 40;
const OFFSET_FPT = 100;
const OFFSET_VNM = 200;
const OFFSET_SSI = 300;

function makeQuote(sym: string, px: number, ts = BAR_START_MS): Quote {
  return {
    v: 1,
    sym,
    ts,
    px,
    ref: BASE_PX,
    ceil: BASE_PX + BAND_OFFSET,
    floor: BASE_PX - BAND_OFFSET,
    open: BASE_PX,
    high: px,
    low: BASE_PX,
    chg: px - BASE_PX,
    chgPct: CHANGE_PCT,
    vol: px * VOL_MULTIPLIER,
    bid: [],
    ask: [],
    session: "CONT",
  };
}

function makeBarEvent(sym: string, close: number, closed: boolean): BarEvent {
  return {
    v: 1,
    sym,
    b: [BAR_START_MS, BASE_PX, close, BASE_PX, close, BAR_VOL],
    closed,
  };
}

describe("FrameBatcher quotes", () => {
  it("coalesces 50 quotes for the same symbol in 1 second into a single q frame with the latest value", () => {
    const batcher = new FrameBatcher();
    for (let index = 1; index <= QUOTE_COUNT; index += 1) {
      batcher.pushQuote(makeQuote("FPT", BASE_PX + index));
    }
    const lastPx = BASE_PX + QUOTE_COUNT;
    const frames = batcher.drain(ONE_SECOND_MS);
    expect(frames).toEqual([
      {
        t: "q",
        ts: ONE_SECOND_MS,
        d: [["FPT", lastPx, QUOTE_COUNT, CHANGE_PCT, lastPx * VOL_MULTIPLIER]],
      },
    ]);
    expect(batcher.drain(ONE_SECOND_MS + HALF_SECOND_MS)).toEqual([]);
  });

  it("batches quotes for 3 symbols into 1 q frame with 3 rows", () => {
    const batcher = new FrameBatcher();
    batcher.pushQuote(makeQuote("FPT", BASE_PX + OFFSET_FPT));
    batcher.pushQuote(makeQuote("VNM", BASE_PX + OFFSET_VNM));
    batcher.pushQuote(makeQuote("SSI", BASE_PX + OFFSET_SSI));
    const frames = batcher.drain(ONE_SECOND_MS);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ t: "q", ts: ONE_SECOND_MS });
    if (frames[0]?.t === "q") {
      expect(frames[0].d.map((row) => row[0])).toEqual(["FPT", "VNM", "SSI"]);
    }
  });
});

describe("FrameBatcher bars", () => {
  it("coalesces open bars to at most 1 per second per channel and never drops closed:true bars", () => {
    const batcher = new FrameBatcher();
    batcher.pushBar(FPT_BAR_CHANNEL, makeBarEvent("FPT", BASE_PX + STEP_A, false));
    batcher.pushBar(FPT_BAR_CHANNEL, makeBarEvent("FPT", BASE_PX + STEP_B, false));
    expect(batcher.drain(ONE_SECOND_MS)).toEqual([
      {
        t: "bar",
        ch: FPT_BAR_CHANNEL,
        b: [BAR_START_MS, BASE_PX, BASE_PX + STEP_B, BASE_PX, BASE_PX + STEP_B, BAR_VOL],
        closed: false,
      },
    ]);

    batcher.pushBar(FPT_BAR_CHANNEL, makeBarEvent("FPT", BASE_PX + STEP_C, false));
    expect(batcher.drain(ONE_SECOND_MS + HALF_SECOND_MS)).toEqual([]);
    batcher.pushBar(FPT_BAR_CHANNEL, makeBarEvent("FPT", BASE_PX + STEP_D, true));
    expect(batcher.drain(ONE_SECOND_MS + HALF_SECOND_MS)).toEqual([
      {
        t: "bar",
        ch: FPT_BAR_CHANNEL,
        b: [BAR_START_MS, BASE_PX, BASE_PX + STEP_D, BASE_PX, BASE_PX + STEP_D, BAR_VOL],
        closed: true,
      },
    ]);
  });
});

describe("FrameBatcher property", () => {
  it("property: emits at most 1 q frame in any 1-second window across arbitrary quote pushes", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            sym: fc.constantFrom("FPT", "VNM", "SSI"),
            px: fc.integer({ min: 1000, max: 200_000 }),
            dt: fc.integer({ min: 0, max: 400 }),
          }),
          { minLength: 1, maxLength: 60 },
        ),
        (events) => {
          const batcher = new FrameBatcher();
          let now = ONE_SECOND_MS;
          const qTimestamps: number[] = [];
          for (const event of events) {
            now += event.dt;
            batcher.pushQuote(makeQuote(event.sym, event.px, now));
            for (const frame of batcher.drain(now)) {
              if (frame.t === "q") qTimestamps.push(now);
            }
          }
          for (let index = 1; index < qTimestamps.length; index += 1) {
            const current = qTimestamps[index] ?? 0;
            const previous = qTimestamps[index - 1] ?? 0;
            expect(current - previous).toBeGreaterThanOrEqual(ONE_SECOND_MS);
          }
        },
      ),
    );
  });
});
