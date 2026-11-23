import { z } from "zod";

const SYMBOL_MAX_LENGTH = 20;
const BARS_LIMIT_MAX = 5000;
const BARS_LIMIT_DEFAULT = 1000;
const INSTRUMENTS_LIMIT_MAX = 50;
const INSTRUMENTS_LIMIT_DEFAULT = 20;

export const timeframeSchema = z.enum(["1D", "1W", "1M"]);

export const barsQuerySchema = z.object({
  symbol: z.string().min(1).max(SYMBOL_MAX_LENGTH).describe("Case-insensitive ticker, e.g. FPT"),
  tf: timeframeSchema.default("1D"),
  to: z.iso.date().optional().describe("Last session date to include (inclusive)"),
  limit: z.coerce.number().int().min(1).max(BARS_LIMIT_MAX).default(BARS_LIMIT_DEFAULT),
});

/** Prices are integers in the instrument's minor unit; divide by 10^priceScale to display. */
export const barSchema = z.object({
  time: z.iso.date().describe("Session date, or the first day of the 1W/1M bucket"),
  open: z.number().int(),
  high: z.number().int(),
  low: z.number().int(),
  close: z.number().int(),
  volume: z.number().int(),
});

export const barsResponseSchema = z.object({
  symbol: z.string(),
  priceScale: z.number().int(),
  timeframe: timeframeSchema,
  bars: z.array(barSchema),
});

export const instrumentsQuerySchema = z.object({
  q: z
    .string()
    .min(1)
    .max(SYMBOL_MAX_LENGTH)
    .describe("Case-insensitive symbol prefix or name substring"),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(INSTRUMENTS_LIMIT_MAX)
    .default(INSTRUMENTS_LIMIT_DEFAULT),
});

export const instrumentSchema = z.object({
  symbol: z.string(),
  exchange: z.string(),
  name: z.string().nullable(),
  kind: z.string(),
  priceScale: z.number().int(),
});

export const instrumentsResponseSchema = z.object({
  instruments: z.array(instrumentSchema),
});

export const problemCodeSchema = z.enum([
  "VALIDATION_FAILED",
  "INSTRUMENT_NOT_FOUND",
  "NOT_FOUND",
  "INTERNAL",
  "ORIGIN_MISMATCH",
  "UNAUTHENTICATED",
  "EMAIL_NOT_VERIFIED",
  "EMAIL_TAKEN",
  "EMAIL_ALREADY_VERIFIED",
  "PASSWORD_TOO_SHORT",
  "PASSWORD_TOO_COMMON",
  "INVALID_CREDENTIALS",
  "INVALID_PASSWORD",
  "LOGIN_LOCKED",
  "ACCOUNT_DELETE_LOCKED",
  "RESEND_TOO_SOON",
  "TOKEN_INVALID",
  "TOKEN_USED",
  "TOKEN_EXPIRED",
  "NICKNAME_CHANGE_TOO_SOON",
  "SESSION_NOT_FOUND",
  "WATCHLIST_LIMIT",
  "UNKNOWN_SYMBOL",
  "PRECONDITION_REQUIRED",
  "WATCHLIST_VERSION_CONFLICT",
]);

/** RFC 9457 problem details; `code` is the stable machine-readable discriminator. */
export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  code: problemCodeSchema,
  /** Only on 412 WATCHLIST_VERSION_CONFLICT: the version the client must reload. */
  currentVersion: z.int().positive().optional(),
});

export type Timeframe = z.infer<typeof timeframeSchema>;
export type BarsQuery = z.infer<typeof barsQuerySchema>;
export type Bar = z.infer<typeof barSchema>;
export type BarsResponse = z.infer<typeof barsResponseSchema>;
export type InstrumentsQuery = z.infer<typeof instrumentsQuerySchema>;
export type Instrument = z.infer<typeof instrumentSchema>;
export type InstrumentsResponse = z.infer<typeof instrumentsResponseSchema>;
export type ProblemCode = z.infer<typeof problemCodeSchema>;
export type Problem = z.infer<typeof problemSchema>;
