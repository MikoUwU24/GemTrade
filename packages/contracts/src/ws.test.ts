/* eslint-disable no-magic-numbers -- wire-format fixtures are literal protocol examples */
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  channelSchema,
  clientMessageSchema,
  MAX_CHANNELS_PER_CONNECTION,
  serverMessageSchema,
  WS_ERROR_CODES,
} from "./ws.js";

const OVER_LIMIT = 201;
const SPEC_Q_FRAME = { t: "q", ts: 1763620215000, d: [["FPT", 125300, 1200, 0.97, 3812400]] };
const BAR_FRAME = { t: "bar", ch: "bar:FPT:1m", b: [1, 2, 3, 1, 2, 5], closed: false };

describe("channelSchema", () => {
  it.each(["q:FPT", "q:BINANCE:BTCUSDT", "bar:FPT:1m", "idx:VNINDEX", "user:3f2a-bc"])(
    "accepts %s",
    (channel) => {
      expect(channelSchema.parse(channel)).toBe(channel);
    },
  );

  it.each(["q:fpt", "bar:FPT:5m", "idx:", "x:FPT"])("rejects %s", (channel) => {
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
