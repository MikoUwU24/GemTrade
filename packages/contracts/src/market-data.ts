import { z } from "zod";

import { SYMBOL_MAX_LENGTH } from "./markets.js";

const BOOK_MAX_LEVELS = 3;

const nonNegativeInt = z.int().nonnegative();

export const SESSION_PHASES = ["ATO", "CONT", "BREAK", "ATC", "CLOSED"] as const;
export const sessionPhaseSchema = z.enum(SESSION_PHASES);

/** Prices and volumes are integers scaled by the instrument's price_scale (ADR-14); never floats. */
export const tickSchema = z.object({
  v: z.literal(1),
  src: z.string().min(1),
  sym: z.string().min(1).max(SYMBOL_MAX_LENGTH),
  ts: nonNegativeInt.describe("Event time, epoch ms UTC"),
  px: nonNegativeInt,
  vol: nonNegativeInt.describe("Volume of this tick, not cumulative"),
  side: z.enum(["B", "S", "U"]),
  seq: nonNegativeInt.optional(),
});

const bookLevelSchema = z.tuple([nonNegativeInt, nonNegativeInt]);

export const bookSchema = z.object({
  sym: z.string().min(1).max(SYMBOL_MAX_LENGTH),
  ts: nonNegativeInt,
  bids: z.array(bookLevelSchema).max(BOOK_MAX_LEVELS),
  asks: z.array(bookLevelSchema).max(BOOK_MAX_LEVELS),
});

/** value is scaled by 10^2 (index price scale). */
export const indexTickSchema = z.object({
  code: z.string().min(1).max(SYMBOL_MAX_LENGTH),
  ts: nonNegativeInt,
  value: nonNegativeInt,
  chg: z.int(),
  vol: nonNegativeInt,
});

export const sessionEventSchema = z.object({
  v: z.literal(1),
  kind: z.literal("session"),
  market: z.string().min(1),
  phase: sessionPhaseSchema,
  ts: nonNegativeInt,
});

export const clockEventSchema = z.object({
  v: z.literal(1),
  kind: z.literal("clock"),
  ts: nonNegativeInt,
});

export const sourceSwitchEventSchema = z.object({
  v: z.literal(1),
  kind: z.literal("source_switch"),
  from: z.string().min(1),
  to: z.string().min(1),
  ts: nonNegativeInt,
});

export const sysMessageSchema = z.discriminatedUnion("kind", [
  sessionEventSchema,
  clockEventSchema,
  sourceSwitchEventSchema,
]);

/** [bucketStartMs, open, high, low, close, volume] */
export const bar1mSchema = z.tuple([
  nonNegativeInt,
  nonNegativeInt,
  nonNegativeInt,
  nonNegativeInt,
  nonNegativeInt,
  nonNegativeInt,
]);

/**
 * Prices are integers scaled by the instrument's price_scale (ADR-14). A symbol with no
 * trade yet today has px = ref and open/high/low/vol = 0; bid/ask are empty without a book.
 */
export const quoteSchema = z.object({
  v: z.literal(1),
  sym: z.string().min(1).max(SYMBOL_MAX_LENGTH),
  ts: nonNegativeInt,
  px: nonNegativeInt,
  ref: nonNegativeInt,
  ceil: nonNegativeInt,
  floor: nonNegativeInt,
  open: nonNegativeInt,
  high: nonNegativeInt,
  low: nonNegativeInt,
  chg: z.int().describe("px - ref"),
  chgPct: z.number().describe("Percent change rounded to 2 decimals by the producer"),
  vol: nonNegativeInt.describe("Cumulative volume for the trading date"),
  bid: z.array(bookLevelSchema).max(BOOK_MAX_LEVELS),
  ask: z.array(bookLevelSchema).max(BOOK_MAX_LEVELS),
  session: sessionPhaseSchema,
});

export const barEventSchema = z.object({
  v: z.literal(1),
  sym: z.string().min(1).max(SYMBOL_MAX_LENGTH),
  b: bar1mSchema,
  closed: z.boolean(),
});

export type SessionPhase = z.infer<typeof sessionPhaseSchema>;
export type Tick = z.infer<typeof tickSchema>;
export type Book = z.infer<typeof bookSchema>;
export type IndexTick = z.infer<typeof indexTickSchema>;
export type SessionEvent = z.infer<typeof sessionEventSchema>;
export type ClockEvent = z.infer<typeof clockEventSchema>;
export type SysMessage = z.infer<typeof sysMessageSchema>;
export type SourceSwitchEvent = z.infer<typeof sourceSwitchEventSchema>;
export type Quote = z.infer<typeof quoteSchema>;
export type BarEvent = z.infer<typeof barEventSchema>;
export type Bar1m = z.infer<typeof bar1mSchema>;
