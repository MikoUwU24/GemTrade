import { z } from "zod";

import { fxOrderStatusSchema } from "./fx.js";
import { bar1mSchema, sessionPhaseSchema } from "./market-data.js";
import { marketSymbolSchema, SYMBOL_MAX_LENGTH } from "./markets.js";
import { notificationTypeSchema } from "./notifications.js";
import { orderStatusSchema } from "./trading.js";

export const MAX_CHANNELS_PER_CONNECTION = 200;
export const WS_ERROR_CODES = ["bad_channel", "too_many_channels", "rate_limited"] as const;

// Quote and bar channels also carry namespaced demo symbols such as BINANCE:BTCUSDT.
const CHANNEL_SYMBOL = `[A-Z0-9:.-]{1,${SYMBOL_MAX_LENGTH}}`;
const CHANNEL_PATTERN = new RegExp(
  `^(?:(?:q|bar15):${CHANNEL_SYMBOL}|bar:${CHANNEL_SYMBOL}:1m|idx:[A-Z0-9.-]{1,${SYMBOL_MAX_LENGTH}}|user:[0-9a-f-]{1,36})$`,
);

export const channelSchema = z.string().regex(CHANNEL_PATTERN);

const channelListSchema = z.array(channelSchema).max(MAX_CHANNELS_PER_CONNECTION);

export const clientMessageSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("sub"), ch: channelListSchema }),
  z.object({ op: z.literal("unsub"), ch: channelListSchema }),
  z.object({ op: z.literal("ping"), t: z.int().nonnegative() }),
]);

/** [sym, px, chg, chgPct, cumulativeVolume] */
const quoteRowSchema = z.tuple([
  z.string(),
  z.int(),
  z.int(),
  z.number(),
  z.int().nonnegative(),
]);

export const serverMessageSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("hello"),
    sid: z.string(),
    server_ts: z.int().nonnegative(),
    session: sessionPhaseSchema,
    limits: z.object({ max_ch: z.int().positive() }),
  }),
  z.object({ t: z.literal("snap"), ch: channelSchema, d: z.unknown() }),
  z.object({ t: z.literal("q"), ts: z.int().nonnegative(), d: z.array(quoteRowSchema) }),
  z.object({ t: z.literal("bar"), ch: channelSchema, b: bar1mSchema, closed: z.boolean() }),
  z.object({ t: z.literal("evt"), kind: z.string(), id: z.string(), version: z.int().positive().optional() }),
  z.object({
    t: z.literal("sys"),
    session: sessionPhaseSchema.optional(),
    source_switch: z.object({ from: z.string(), to: z.string() }).optional(),
  }),
  z.object({ t: z.literal("pong"), ts: z.int().nonnegative().optional() }),
  z.object({ t: z.literal("err"), code: z.enum(WS_ERROR_CODES), msg: z.string().optional() }),
]);

/** Published on `user:{id}`; later phases add members. */
export const userEventSchema = z.discriminatedUnion("evt", [
  z.object({ evt: z.literal("watchlist_changed"), id: z.uuid(), version: z.int().positive() }),
  z.object({ evt: z.literal("chart_layout_changed"), id: marketSymbolSchema, version: z.int().positive() }),
  z.object({ evt: z.literal("order_changed"), id: z.uuid(), status: orderStatusSchema }),
  z.object({ evt: z.literal("fx_order_changed"), id: z.uuid(), status: fxOrderStatusSchema }),
  z.object({ evt: z.literal("notification"), id: z.uuid(), type: notificationTypeSchema }),
]);

export type UserEvent = z.infer<typeof userEventSchema>;
export type Channel = z.infer<typeof channelSchema>;
export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type WsErrorCode = (typeof WS_ERROR_CODES)[number];
