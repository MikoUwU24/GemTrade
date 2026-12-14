import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  channelSchema,
  clientMessageSchema,
  MAX_CHANNELS_PER_CONNECTION,
  serverMessageSchema,
  userEventSchema,
  WS_ERROR_CODES,
} from "./ws.js";

const OVER_LIMIT = 201;
const QUOTE_PRICE = 125_300;
const QUOTE_VOLUME = 1200;
const QUOTE_CHANGE_PCT = 0.97;
const QUOTE_TOTAL_VOLUME = 3_812_400;
const QUOTE_ROW = ["FPT", QUOTE_PRICE, QUOTE_VOLUME, QUOTE_CHANGE_PCT, QUOTE_TOTAL_VOLUME];
const SPEC_Q_FRAME = { t: "q", ts: 1_763_620_215_000, d: [QUOTE_ROW] };
const BAR_HIGH = 2;
const BAR_LOW = 3;
const BAR_VOLUME = 5;
const BAR_TUPLE = [1, BAR_HIGH, BAR_LOW, 1, BAR_HIGH, BAR_VOLUME];
const BAR_FRAME = { t: "bar", ch: "bar:FPT:1m", b: BAR_TUPLE, closed: false };

describe("channelSchema", () => {
  it.each([
    "q:FPT",
    "q:BINANCE:BTCUSDT",
    "q:AAPL.US",
    "q:BRK.B.US",
    "q:BRK-B.US",
    "bar:FPT:1m",
    "bar:AAPL.US:1m",
    "bar15:AAPL.US",
    "bar15:BRK-B.US",
    "idx:VNINDEX",
    "user:3f2a-bc",
  ])(
    "accepts %s",
    (channel) => {
      expect(channelSchema.parse(channel)).toBe(channel);
    },
  );

  it.each(["q:fpt", "q:AAPL US", "bar:FPT:5m", "bar15:AAPL US", "idx:", "x:FPT"])("rejects %s", (channel) => {
    expect(() => channelSchema.parse(channel)).toThrow(ZodError);
  });
});

describe("clientMessageSchema", () => {
  it("parses sub, unsub and ping", () => {
    expect(clientMessageSchema.parse({ op: "sub", ch: ["q:FPT", "idx:VNINDEX"] }).op).toBe("sub");
    expect(clientMessageSchema.parse({ op: "unsub", ch: ["q:FPT"] }).op).toBe("unsub");
    expect(clientMessageSchema.parse({ op: "ping", t: 1763620215000 }).op).toBe("ping");
  });

  it("accepts exactly the channel limit and rejects one more", () => {
    const channels = (count: number) => Array.from({ length: count }, (_, index) => `q:S${index}`);
    expect(MAX_CHANNELS_PER_CONNECTION).toBe(OVER_LIMIT - 1);
    expect(
      clientMessageSchema.parse({ op: "sub", ch: channels(MAX_CHANNELS_PER_CONNECTION) }).op,
    ).toBe("sub");
    expect(() =>
      clientMessageSchema.parse({ op: "sub", ch: channels(MAX_CHANNELS_PER_CONNECTION + 1) }),
    ).toThrow(ZodError);
  });
});

describe("serverMessageSchema", () => {
  it("parses the aggregated q frame from the spec", () => {
    expect(serverMessageSchema.parse(SPEC_Q_FRAME)).toEqual(SPEC_Q_FRAME);
  });

  it("parses hello, bar, evt, sys, pong and snap", () => {
    const frames = [
      { t: "hello", sid: "abc", server_ts: 1, session: "CONT", limits: { max_ch: 200 } },
      BAR_FRAME,
      { t: "evt", kind: "order_filled", id: "o1" },
      { t: "sys", session: "ATC" },
      { t: "pong", ts: 1 },
      { t: "snap", ch: "q:FPT", d: { px: 1 } },
    ];
    for (const frame of frames) {
      expect(serverMessageSchema.parse(frame)).toEqual(frame);
    }
  });

  it.each(WS_ERROR_CODES)("accepts err code %s", (code) => {
    expect(serverMessageSchema.parse({ t: "err", code }).t).toBe("err");
  });

  it("rejects an unknown err code", () => {
    expect(() => serverMessageSchema.parse({ t: "err", code: "boom" })).toThrow(ZodError);
  });
});

describe("userEventSchema", () => {
  const WATCHLIST_VERSION = 3;
  const WATCHLIST_ID = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a11";

  it("parses chart_layout_changed with a symbol id", () => {
    const event = { evt: "chart_layout_changed", id: "FPT", version: 2 };
    expect(userEventSchema.parse(event)).toEqual(event);
  });

  it("parses watchlist_changed", () => {
    const event = { evt: "watchlist_changed", id: WATCHLIST_ID, version: WATCHLIST_VERSION };
    expect(userEventSchema.parse(event)).toEqual(event);
  });

  it("parses notification", () => {
    const event = { evt: "notification", id: WATCHLIST_ID, type: "margin_warning" };
    expect(userEventSchema.parse(event)).toEqual(event);
  });

  it("rejects a non-uuid id, unknown notification type, and unknown evt", () => {
    expect(
      userEventSchema.safeParse({ evt: "watchlist_changed", id: "x", version: 1 }).success,
    ).toBe(false);
    expect(
      userEventSchema.safeParse({ evt: "notification", id: WATCHLIST_ID, type: "unknown" }).success,
    ).toBe(false);
    expect(userEventSchema.safeParse({ evt: "nope", id: WATCHLIST_ID, version: 1 }).success).toBe(
      false,
    );
  });
});
