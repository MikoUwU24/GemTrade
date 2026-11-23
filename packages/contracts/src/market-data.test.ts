import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  bar1mSchema,
  bookSchema,
  clockEventSchema,
  indexTickSchema,
  sessionEventSchema,
  sysMessageSchema,
  tickSchema,
} from "./market-data.js";

const SPEC_TICK = {
  v: 1,
  src: "dnse",
  sym: "FPT",
  ts: 1763620215123,
  px: 125300,
  vol: 1500,
  side: "B",
  seq: 88123,
};
const BTC_PRICE = 100_000;
const CRYPTO_PRICE_SCALE = 1e8;
const BTC_PRICE_SCALED = BTC_PRICE * CRYPTO_PRICE_SCALE;
const LEVEL_PRICE = 125_300;
const LEVEL_VOLUME = 100;
const BOOK_LEVEL = [LEVEL_PRICE, LEVEL_VOLUME];
const BAR_OPEN_TS = 1_763_620_200_000;
const BAR_HIGH = 2;
const BAR_VOLUME = 10;
const GOOD_BAR = [BAR_OPEN_TS, 1, BAR_HIGH, 0, 1, BAR_VOLUME];
const FLOAT_OPEN = 1.5;
const FLOAT_BAR = [BAR_OPEN_TS, FLOAT_OPEN, BAR_HIGH, 0, 1, BAR_VOLUME];
const BAR_LENGTH = 6;

describe("tickSchema", () => {
  it("parses the architecture example", () => {
    expect(tickSchema.parse(SPEC_TICK)).toEqual(SPEC_TICK);
  });

  it("allows a missing seq", () => {
    const withoutSeq = Object.fromEntries(Object.entries(SPEC_TICK).filter(([key]) => key !== "seq"));
    expect(tickSchema.parse(withoutSeq)).toEqual(withoutSeq);
  });

  it("rejects a float price", () => {
    expect(() => tickSchema.parse({ ...SPEC_TICK, px: 125300.5 })).toThrow(ZodError);
  });

  it("rejects an unknown side", () => {
    expect(() => tickSchema.parse({ ...SPEC_TICK, side: "X" })).toThrow(ZodError);
  });

  it("rejects a negative timestamp", () => {
    expect(() => tickSchema.parse({ ...SPEC_TICK, ts: -1 })).toThrow(ZodError);
  });

  it("accepts a BTC price scaled by 1e8 as a safe integer", () => {
    const tick = tickSchema.parse({ ...SPEC_TICK, src: "binance", sym: "BINANCE:BTCUSDT", px: BTC_PRICE_SCALED });
    expect(tick.px).toBe(BTC_PRICE_SCALED);
    expect(Number.isSafeInteger(tick.px)).toBe(true);
  });
});

describe("bookSchema", () => {
  it("parses up to three levels per side", () => {
    const book = { sym: "FPT", ts: 1, bids: [BOOK_LEVEL, BOOK_LEVEL, BOOK_LEVEL], asks: [BOOK_LEVEL] };
    expect(bookSchema.parse(book)).toEqual(book);
  });

  it("rejects a fourth BOOK_LEVEL", () => {
    const book = { sym: "FPT", ts: 1, bids: [BOOK_LEVEL, BOOK_LEVEL, BOOK_LEVEL, BOOK_LEVEL], asks: [] };
    expect(() => bookSchema.parse(book)).toThrow(ZodError);
  });
});

describe("indexTickSchema", () => {
  it("parses an index tick", () => {
    const tick = { code: "VNINDEX", ts: 1763620215123, value: 128745, chg: -120, vol: 900000 };
    expect(indexTickSchema.parse(tick)).toEqual(tick);
  });
});

describe("session and clock events", () => {
  it("parses a session event", () => {
    const event = { v: 1, kind: "session", market: "HOSE", phase: "ATC", ts: 1 };
    expect(sessionEventSchema.parse(event)).toEqual(event);
  });

  it("rejects an unknown phase", () => {
    const event = { v: 1, kind: "session", market: "HOSE", phase: "LUNCH", ts: 1 };
    expect(() => sessionEventSchema.parse(event)).toThrow(ZodError);
  });

  it("parses a clock event", () => {
    const event = { v: 1, kind: "clock", ts: 1 };
    expect(clockEventSchema.parse(event)).toEqual(event);
  });

  it("discriminates the sys union on kind", () => {
    expect(sysMessageSchema.parse({ v: 1, kind: "clock", ts: 1 }).kind).toBe("clock");
    expect(() => sysMessageSchema.parse({ v: 1, kind: "other", ts: 1 })).toThrow(ZodError);
  });
});

describe("bar1mSchema", () => {
  it("parses a six-integer tuple", () => {
    expect(bar1mSchema.parse(GOOD_BAR)).toHaveLength(BAR_LENGTH);
  });

  it("rejects a float component", () => {
    expect(() => bar1mSchema.parse(FLOAT_BAR)).toThrow(ZodError);
  });
});
