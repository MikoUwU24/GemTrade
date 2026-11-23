import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  bar1mSchema,
  barEventSchema,
  bookSchema,
  clockEventSchema,
  indexTickSchema,
  quoteSchema,
  sessionEventSchema,
  sourceSwitchEventSchema,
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

const QUOTE_PX = 125_300;
const QUOTE_REF = 124_100;
const QUOTE_CEIL = 132_787;
const QUOTE_FLOOR = 115_413;
const QUOTE_CHG = 1200;
const QUOTE_CHG_PCT = 0.97;
const QUOTE_VOL = 1_234_500;
const QUOTE_LEVEL_STEP = 100;
const QUOTE_LEVEL_VOL = 500;
const BOOK_DEPTH = 3;
const OVER_DEPTH = BOOK_DEPTH + 1;
const QUOTE_TS = 1_763_620_215_123;
const bookLevels = (start: number, count: number) =>
  Array.from({ length: count }, (_, index) => [
    start + index * QUOTE_LEVEL_STEP,
    QUOTE_LEVEL_VOL,
  ]);
const SPEC_QUOTE = {
  v: 1,
  sym: "FPT",
  ts: QUOTE_TS,
  px: QUOTE_PX,
  ref: QUOTE_REF,
  ceil: QUOTE_CEIL,
  floor: QUOTE_FLOOR,
  open: QUOTE_REF,
  high: QUOTE_PX,
  low: QUOTE_REF,
  chg: QUOTE_CHG,
  chgPct: QUOTE_CHG_PCT,
  vol: QUOTE_VOL,
  bid: bookLevels(QUOTE_PX, BOOK_DEPTH),
  ask: bookLevels(QUOTE_PX + QUOTE_LEVEL_STEP, BOOK_DEPTH),
  session: "CONT",
};

describe("quoteSchema", () => {
  it("parses a full quote with three book levels", () => {
    expect(quoteSchema.parse(SPEC_QUOTE)).toEqual(SPEC_QUOTE);
  });

  it("accepts empty book sides and a negative change", () => {
    const quote = { ...SPEC_QUOTE, bid: [], ask: [], chg: -QUOTE_CHG, chgPct: -QUOTE_CHG_PCT };
    expect(quoteSchema.parse(quote).bid).toEqual([]);
  });

  it("rejects a fourth book level", () => {
    const quote = { ...SPEC_QUOTE, bid: bookLevels(QUOTE_PX, OVER_DEPTH) };
    expect(() => quoteSchema.parse(quote)).toThrow(ZodError);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])("rejects chgPct %s", (chgPct) => {
    expect(() => quoteSchema.parse({ ...SPEC_QUOTE, chgPct })).toThrow(ZodError);
  });

  it("rejects a float price", () => {
    expect(() => quoteSchema.parse({ ...SPEC_QUOTE, px: 1.5 })).toThrow(ZodError);
  });

  it("rejects an unknown session phase", () => {
    expect(() => quoteSchema.parse({ ...SPEC_QUOTE, session: "LUNCH" })).toThrow(ZodError);
  });
});

describe("barEventSchema", () => {
  it("parses a bar with its closed flag", () => {
    const event = { v: 1, sym: "FPT", b: GOOD_BAR, closed: false };
    expect(barEventSchema.parse(event)).toEqual(event);
  });

  it("requires the closed flag", () => {
    expect(() => barEventSchema.parse({ v: 1, sym: "FPT", b: GOOD_BAR })).toThrow(ZodError);
  });
});

describe("sourceSwitchEventSchema", () => {
  const SWITCH = { v: 1, kind: "source_switch", from: "dnse", to: "ssi", ts: QUOTE_TS };

  it("parses a source switch", () => {
    expect(sourceSwitchEventSchema.parse(SWITCH)).toEqual(SWITCH);
  });

  it("is accepted by the sys union", () => {
    expect(sysMessageSchema.parse(SWITCH).kind).toBe("source_switch");
  });
});
