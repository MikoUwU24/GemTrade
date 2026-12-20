import { z } from "zod";

import { chartLayoutResponseSchema } from "./chart-layout.js";
import { quoteSchema, sessionPhaseSchema } from "./market-data.js";
import { currencySchema, freshnessSchema, marketSchema, SYMBOL_MAX_LENGTH } from "./markets.js";

const BARS_LIMIT_MAX = 5000;
const BARS_LIMIT_DEFAULT = 1000;
const INSTRUMENTS_LIMIT_MAX = 50;
const INSTRUMENTS_LIMIT_DEFAULT = 20;
export const QUOTES_SYMBOLS_MAX = 2000;

export const INTRADAY_TIMEFRAMES = ["1m", "5m", "15m", "1h"] as const;
export const DAILY_TIMEFRAMES = ["1D", "1W", "1M"] as const;
export const timeframeSchema = z.enum([...INTRADAY_TIMEFRAMES, ...DAILY_TIMEFRAMES]);

const dateOrEpochMsSchema = z.union([
  z.iso.date(),
  z.string().regex(/^\d+$/, "Expected YYYY-MM-DD or epoch milliseconds"),
]);

export const barsQuerySchema = z.object({
  symbol: z.string().min(1).max(SYMBOL_MAX_LENGTH).describe("Case-insensitive ticker, e.g. FPT or VN30F1M"),
  tf: timeframeSchema.default("1D"),
  from: dateOrEpochMsSchema
    .optional()
    .describe("First bar to include (inclusive): epoch ms for 1m/5m/15m/1h, YYYY-MM-DD for 1D/1W/1M"),
  to: dateOrEpochMsSchema
    .optional()
    .describe("Last bar to include (inclusive): epoch ms for 1m/5m/15m/1h, YYYY-MM-DD for 1D/1W/1M"),
  limit: z.coerce.number().int().min(1).max(BARS_LIMIT_MAX).default(BARS_LIMIT_DEFAULT),
});

/** Prices are integers in the instrument's minor unit; divide by 10^priceScale to display. */
export const barSchema = z.object({
  time: z
    .string()
    .describe("YYYY-MM-DD for 1D/1W/1M, or epoch ms digits string for intraday 1m/5m/15m/1h"),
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

export const cwDetailSchema = z.object({
  underlying: z.string(),
  issuer: z.string(),
  exercisePrice: z.number().int(),
  conversionRatio: z.number(),
  maturityDate: z.iso.date(),
  lastTradingDate: z.iso.date(),
});

export const futureDetailSchema = z.object({
  underlyingIndex: z.string(),
  contractMonth: z.iso.date(),
  lastTradingDate: z.iso.date(),
  multiplier: z.number().int(),
});

export const priceClassSchema = z.enum(["realtime", "delayed"]);

export const instrumentDetailSchema = instrumentSchema.extend({
  liveSymbol: z
    .string()
    .describe(
      "Code the realtime channels (q:, bar:) and /quotes rows are keyed by: the front-month contract for VN30F1M/VN30F2M, otherwise equal to symbol",
    ),
  market: marketSchema.optional(),
  currency: currencySchema.optional(),
  priceClass: priceClassSchema.optional(),
  cw: cwDetailSchema.optional(),
  future: futureDetailSchema.optional(),
});

export const QUOTE_GROUP_PATTERN =
  /^(VN30|HOSE|HNX|UPCOM|CW|FUT|US_UNIVERSE|US_REALTIME|NYSE|NASDAQ|XETRA_UNIVERSE|LSE_UNIVERSE|PARIS_UNIVERSE|TSE_UNIVERSE|XETRA|LSE|EPA|TSE|watchlist:[0-9a-fA-F-]{36})$/;

export const quotesQuerySchema = z
  .object({
    symbols: z.string().min(1).optional().describe("Comma-separated tickers, up to 2000"),
    group: z
      .string()
      .regex(QUOTE_GROUP_PATTERN)
      .optional()
      .describe("VN30 | HOSE | HNX | UPCOM | CW | FUT | US_UNIVERSE | US_REALTIME | NYSE | NASDAQ | XETRA_UNIVERSE | LSE_UNIVERSE | PARIS_UNIVERSE | TSE_UNIVERSE | XETRA | LSE | EPA | TSE | watchlist:{id}"),
  })
  .refine((query) => (query.symbols !== undefined) !== (query.group !== undefined), {
    message: "Provide exactly one of symbols or group",
  });

export const quoteWithFreshnessSchema = quoteSchema.extend({
  freshness: freshnessSchema.optional(),
});

export const quotesResponseSchema = z.object({
  quotes: z.array(quoteWithFreshnessSchema),
  session: sessionPhaseSchema,
  priceScales: z.record(z.string(), z.number().int()).optional(),
});

export const sessionResponseSchema = z.object({
  phase: sessionPhaseSchema,
  tradingDate: z.iso.date(),
  source: z.string(),
  delayMs: z.number().int().nonnegative(),
});

export const problemCodeSchema = z.enum([
  "VALIDATION_FAILED",
  "INSTRUMENT_NOT_FOUND",
  "MARKET_NOT_FOUND",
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
  "ORDER_SESSION_CLOSED",
  "ORDER_TYPE_PHASE_MISMATCH",
  "ORDER_PRICE_TICK_INVALID",
  "ORDER_PRICE_OUT_OF_BAND",
  "ORDER_QUANTITY_LOT_INVALID",
  "ORDER_CASH_INSUFFICIENT",
  "ORDER_POSITION_INSUFFICIENT",
  "ORDER_INSTRUMENT_NOT_TRADABLE",
  "ORDER_PRICE_LIMITS_UNAVAILABLE",
  "ORDER_STATUS_NOT_CANCELLABLE",
  "ORDER_IDEMPOTENCY_KEY_REUSED",
  "ORDER_MARGIN_INSUFFICIENT",
  "ORDER_TYPE_NOT_SUPPORTED",
  "ORDER_CONTRACT_UNRESOLVED",
  "ACCOUNT_STATUS_INACTIVE",
  "ACCOUNT_RESET_TOO_SOON",
  "ACCOUNT_LOCK_TIMEOUT",
  "JOB_ALREADY_RUNNING",
  "ALERT_LIMIT",
  "ALERT_NOT_FOUND",
  "ALERT_INSTRUMENT_INACTIVE",
  "ALERT_CONDITION_INVALID",
  "ALERT_EXPIRED",
  "ALERT_STATUS_CONFLICT",
  "SCREENER_SNAPSHOT_MISSING",
  "SCREEN_LIMIT_REACHED",
  "SCREEN_NAME_TAKEN",
  "SCREEN_QUERY_INVALID",
  "PERFORMANCE_DATA_MISSING",
  "BACKTEST_DAILY_LIMIT",
  "BACKTEST_EMPTY_UNIVERSE",
  "FORBIDDEN",
  "ACCOUNT_NOT_RESETTABLE",
  "SEASON_ALREADY_JOINED",
  "SEASON_REGISTRATION_CLOSED",
  "SEASON_NOT_RUNNING",
  "SEASON_LOCKED",
  "SEASON_MARKET_MISMATCH",
  "RATE_LIMITED",
  "CONDITIONAL_LIMIT_REACHED",
  "CONDITIONAL_ACCOUNT_KIND",
  "CONDITIONAL_POSITION_INSUFFICIENT",
  "CONDITIONAL_POSITION_CLOSED",
  "CONDITIONAL_OCO_ORDER",
  "CONDITIONAL_NOT_ACTIVE",
  "CHART_LAYOUT_NOT_FOUND",
  "CHART_LAYOUT_VERSION_CONFLICT",
  "CHART_DRAWING_SYMBOL_LIMIT",
  "ORDER_NOT_REPLACEABLE",
  "ORDER_REPLACE_UNSUPPORTED",
  "EXPORT_DAILY_LIMIT",
  "CONDITIONAL_TICK_SIZE",
  "CALENDAR_RANGE_INVALID",
  "NEWS_CURSOR_INVALID",
  "NEWS_SOURCE_NOT_FOUND",
  "NEWS_TAG_NOT_FOUND",
  "NEWS_ALIAS_NOT_FOUND",
  "BLOG_POST_NOT_FOUND",
  "BLOG_SLUG_TAKEN",
  "BLOG_POST_NOT_DRAFT",
  "BLOG_UNKNOWN_SYMBOL",
  "BLOG_IMAGE_TYPE",
  "BLOG_IMAGE_TOO_LARGE",
  "BLOG_IMAGE_NOT_FOUND",
  "BLOG_AUTHOR_BLOCKED",
  "BLOG_AUTHOR_NOT_FOUND",
  "BLOG_POST_LIMIT",
  "BLOG_IMAGE_LIMIT",
  "BLOG_COMMENT_LIMIT",
  "BLOG_POST_EMPTY",
  "BLOG_POST_MODERATED",
  "BLOG_OWN_CONTENT",
  "BLOG_COMMENT_NOT_FOUND",
  "BLOG_COMMENT_EDIT_EXPIRED",
  "BLOG_ALREADY_REPORTED",
  "FOREIGN_TOO_MANY_SYMBOLS",
  "FUNDAMENTALS_NOT_FOUND",
  "ORDER_MARKET_DEGRADED",
  "ORDER_PRICE_LOST",
  "ORDER_INSTRUMENT_OUT_OF_BASKET",
  "INSTRUMENT_MARKET_UNSUPPORTED",
  "ACCOUNT_INTERNATIONAL_EXISTS",
  "FX_ORDER_NOT_FOUND",
  "FX_ORDER_NOT_PENDING",
  "FX_SAME_CURRENCY",
  "FX_CASH_INSUFFICIENT",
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
  /** Only on 412 CHART_LAYOUT_VERSION_CONFLICT. */
  current: chartLayoutResponseSchema.nullable().optional(),
  /** Only on 400 ALERT_CONDITION_INVALID: semantic validation issues in the condition. */
  issues: z.array(z.object({ path: z.string(), code: z.string() })).optional(),
});

export type Timeframe = z.infer<typeof timeframeSchema>;
export type BarsQuery = z.infer<typeof barsQuerySchema>;
export type Bar = z.infer<typeof barSchema>;
export type BarsResponse = z.infer<typeof barsResponseSchema>;
export type InstrumentsQuery = z.infer<typeof instrumentsQuerySchema>;
export type Instrument = z.infer<typeof instrumentSchema>;
export type InstrumentsResponse = z.infer<typeof instrumentsResponseSchema>;
export type CwDetail = z.infer<typeof cwDetailSchema>;
export type FutureDetail = z.infer<typeof futureDetailSchema>;
export type InstrumentDetail = z.infer<typeof instrumentDetailSchema>;
export type PriceClass = z.infer<typeof priceClassSchema>;
export type QuotesQuery = z.infer<typeof quotesQuerySchema>;
export type QuoteWithFreshness = z.infer<typeof quoteWithFreshnessSchema>;
export type QuotesResponse = z.infer<typeof quotesResponseSchema>;
export type SessionResponse = z.infer<typeof sessionResponseSchema>;
export type ProblemCode = z.infer<typeof problemCodeSchema>;
export type Problem = z.infer<typeof problemSchema>;
