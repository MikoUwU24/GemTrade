import {
  INTERNATIONAL_MARKET_IDS,
  INTERNATIONAL_MARKETS,
  MARKET_TIME_ZONE,
  marketOfExchange,
  QUOTES_SYMBOLS_MAX,
  quoteSchema,
  sessionPhaseSchema,
  splitMarketSymbol,
  type Quote,
  type QuoteWithFreshness,
  type SessionPhase,
  type SessionResponse,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import { type Kysely, sql } from "kysely";

import { ProblemError } from "../problem.js";
import { readSymbolFreshness } from "./freshness.js";
import { resolveActualSymbol } from "./queries.js";

const SYS_STATE_KEY = "sys:state";
/** The board's session badge follows HOSE; `hello`, `/session` and forwarded `sys` frames all use it. */
export const BOARD_SESSION_MARKET = "HOSE";
const DEFAULT_PHASE: SessionPhase = "CLOSED";
const DEFAULT_SOURCE = "unknown";
const WATCHLIST_PREFIX = "watchlist:";
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const PERCENT_DIVISOR = 100;
const HOSE_BAND_PCT = 7;
const HNX_BAND_PCT = 10;
const UPCOM_BAND_PCT = 15;
const EXCHANGE_BAND_PCT: Record<string, number> = {
  HOSE: HOSE_BAND_PCT,
  HNX: HNX_BAND_PCT,
  UPCOM: UPCOM_BAND_PCT,
};

export type WarnLogger = Pick<FastifyBaseLogger, "warn">;

export interface QuotesLookupOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
  readonly log: WarnLogger;
}

/** Valkey holds JSON written by our own processor; a parse failure is logged and treated as absent. */
function parseValkeyJson(raw: string, context: { readonly key: string; readonly log: WarnLogger }): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    context.log.warn({ err: error, key: context.key }, "corrupt JSON in Valkey; ignoring the value");
    return undefined;
  }
}

export function vnTradingDate(now: Date, timeZone: string = MARKET_TIME_ZONE.vn): string {
  return tradingDateOf(now, timeZone);
}

function parsePhaseField(raw: string | undefined, log: WarnLogger): SessionPhase {
  if (raw === undefined) return DEFAULT_PHASE;
  const parsed = parseValkeyJson(raw, { key: SYS_STATE_KEY, log });
  if (typeof parsed === "object" && parsed !== null && "phase" in parsed) {
    const checked = sessionPhaseSchema.safeParse((parsed as { phase: unknown }).phase);
    if (checked.success) return checked.data;
  }
  return DEFAULT_PHASE;
}

export async function readSysState(
  redis: Pick<Redis, "hgetall">,
  log: WarnLogger,
): Promise<{ readonly phase: SessionPhase; readonly source: string }> {
  const stored = await redis.hgetall(SYS_STATE_KEY);
  const phase = parsePhaseField(stored[`phase:${BOARD_SESSION_MARKET}`], log);
  const source = stored["source"] ?? DEFAULT_SOURCE;
  return { phase, source };
}

async function resolveWatchlistSymbols(
  db: Kysely<DB>,
  watchlistId: string,
  userId: string | undefined,
): Promise<string[]> {
  if (userId === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `No watchlist ${watchlistId} for this account.`);
  }
  const owned = await db
    .selectFrom("watchlists")
    .select("id")
    .where("id", "=", watchlistId)
    .where("user_id", "=", userId)
    .executeTakeFirst();
  if (owned === undefined) {
    throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `No watchlist ${watchlistId} for this account.`);
  }
  const items = await db
    .selectFrom("watchlist_items")
    .select("symbol")
    .where("watchlist_id", "=", watchlistId)
    .orderBy("position")
    .execute();
  return items.map((item) => item.symbol);
}

/** Universe groups of every international market, plus the US live basket (BR-172). */
const INTERNATIONAL_GROUP_CODES = new Set([
  ...INTERNATIONAL_MARKET_IDS.map((market) => INTERNATIONAL_MARKETS[market].universeGroup),
  "US_REALTIME",
]);

async function resolveInternationalGroupSymbols(db: Kysely<DB>, group: string): Promise<string[] | undefined> {
  if (INTERNATIONAL_GROUP_CODES.has(group)) {
    const rows = await db
      .selectFrom("instrument_groups")
      .innerJoin("instruments", "instruments.symbol", "instrument_groups.symbol")
      .select("instrument_groups.symbol as symbol")
      .where("instrument_groups.code", "=", group)
      .where("instruments.market", "!=", "vn")
      .where("instruments.status", "=", "listed")
      .orderBy("instrument_groups.symbol")
      .limit(QUOTES_SYMBOLS_MAX)
      .execute();
    return rows.map((row) => row.symbol);
  }
  const market = marketOfExchange(group);
  if (market !== null) {
    const rows = await db
      .selectFrom("instruments")
      .select("symbol")
      .where("market", "=", market)
      .where("exchange", "=", group)
      .where("kind", "in", ["stock", "etf"])
      .where("status", "=", "listed")
      .orderBy("symbol")
      .limit(QUOTES_SYMBOLS_MAX)
      .execute();
    return rows.map((row) => row.symbol);
  }
  return undefined;
}

export async function resolveGroupSymbols(
  db: Kysely<DB>,
  group: string,
  userId: string | undefined,
): Promise<string[]> {
  if (group.startsWith(WATCHLIST_PREFIX)) {
    return resolveWatchlistSymbols(db, group.slice(WATCHLIST_PREFIX.length), userId);
  }
  const internationalSymbols = await resolveInternationalGroupSymbols(db, group);
  if (internationalSymbols !== undefined) return internationalSymbols;
  if (group === "VN30") {
    const rows = await db
      .selectFrom("instrument_groups")
      .innerJoin("instruments", "instruments.symbol", "instrument_groups.symbol")
      .select("instrument_groups.symbol as symbol")
      .where("instrument_groups.code", "=", "VN30")
      .where("instruments.market", "=", "vn")
      .where("instruments.status", "=", "listed")
      .orderBy("instrument_groups.symbol")
      .execute();
    return rows.map((row) => row.symbol);
  }
  if (group === "CW" || group === "FUT") {
    const kind = group === "CW" ? "cw" : "future";
    const rows = await db
      .selectFrom("instruments")
      .select("symbol")
      .where("market", "=", "vn")
      .where("kind", "=", kind)
      .where("status", "=", "listed")
      .orderBy("symbol")
      .limit(QUOTES_SYMBOLS_MAX)
      .execute();
    return rows.map((row) => row.symbol);
  }
  const rows = await db
    .selectFrom("instruments")
    .select("symbol")
    .where("market", "=", "vn")
    .where("exchange", "=", group)
    .where("kind", "in", ["stock", "etf"])
    .where("status", "=", "listed")
    .orderBy("symbol")
    .limit(QUOTES_SYMBOLS_MAX)
    .execute();
  return rows.map((row) => row.symbol);
}

function parseRequestedSymbols(raw: string): string[] {
  const unique = new Set<string>();
  for (const token of raw.split(",")) {
    const trimmed = token.trim().toUpperCase();
    if (trimmed !== "") unique.add(trimmed);
  }
  if (unique.size === 0 || unique.size > QUOTES_SYMBOLS_MAX) {
    throw new ProblemError(
      HTTP_BAD_REQUEST,
      "VALIDATION_FAILED",
      `Provide between 1 and ${QUOTES_SYMBOLS_MAX} symbols.`,
    );
  }
  return [...unique];
}

export async function readValkeyQuotes(
  redis: Redis,
  symbols: readonly string[],
  log: WarnLogger,
): Promise<Map<string, Quote>> {
  const found = new Map<string, Quote>();
  if (symbols.length === 0) return found;
  const pipe = redis.pipeline();
  for (const symbol of symbols) {
    pipe.hget(`quote:${symbol}`, "json");
  }
  const results = await pipe.exec();
  if (!results) return found;
  results.forEach(([, raw], index) => {
    const symbol = symbols[index];
    if (typeof raw !== "string" || symbol === undefined) return;
    const parsed = quoteSchema.safeParse(parseValkeyJson(raw, { key: `quote:${symbol}`, log }));
    if (parsed.success) found.set(symbol, parsed.data);
  });
  return found;
}

interface FallbackRow {
  readonly symbol: string;
  readonly exchange: string;
  readonly kind: string;
  readonly priceScale: number;
  readonly ref: number | null;
  readonly ceil: number | null;
  readonly floor: number | null;
  readonly latestClose: number | null;
  readonly lastClose: number | null;
}

function bandPctFor(row: { readonly kind: string; readonly exchange: string }): number {
  // International markets publish no VN-style band; the TSE limit lives in the order rules (D9).
  if (row.kind === "index" || marketOfExchange(row.exchange) !== null) return 0;
  if (row.kind === "cw" || row.kind === "future") return HOSE_BAND_PCT;
  return EXCHANGE_BAND_PCT[row.exchange] ?? HOSE_BAND_PCT;
}

function toFallbackQuote(row: FallbackRow, session: SessionPhase): Quote {
  const ref = row.ref ?? row.latestClose ?? row.lastClose ?? 0;
  const pct = bandPctFor(row);
  const ceil =
    row.ceil ??
    (pct === 0 ? 0 : Math.floor((ref * (PERCENT_DIVISOR + pct)) / PERCENT_DIVISOR));
  const floor =
    row.floor ??
    (pct === 0 ? 0 : Math.ceil((ref * (PERCENT_DIVISOR - pct)) / PERCENT_DIVISOR));
  return {
    v: 1,
    sym: row.symbol,
    ts: 0,
    px: ref,
    ref,
    ceil,
    floor,
    open: 0,
    high: 0,
    low: 0,
    chg: 0,
    chgPct: 0,
    vol: 0,
    bid: [],
    ask: [],
    session,
  };
}

async function loadInstrumentScales(
  db: Kysely<DB>,
  symbols: readonly string[],
): Promise<Record<string, number>> {
  const scales: Record<string, number> = {};
  if (symbols.length === 0) return scales;
  const rows = await db
    .selectFrom("instruments")
    .select(["symbol", "price_scale"])
    .where("symbol", "in", [...symbols])
    .execute();
  for (const row of rows) {
    scales[row.symbol] = row.price_scale;
  }
  return scales;
}

async function loadFallbackQuotes(
  db: Kysely<DB>,
  missing: readonly string[],
  context: { readonly tradingDate: string; readonly session: SessionPhase },
): Promise<Map<string, Quote>> {
  const result = new Map<string, Quote>();
  if (missing.length === 0) return result;
  const { rows } = await sql<FallbackRow>`
    SELECT i.symbol,
           i.exchange,
           i.kind,
           i.price_scale AS "priceScale",
           rp.ref,
           rp.ceil,
           rp.floor,
           lp.close AS "latestClose",
           d.close AS "lastClose"
    FROM instruments i
    LEFT JOIN reference_prices rp
      ON rp.symbol = i.symbol AND rp.trading_date = ${context.tradingDate}::date
    LEFT JOIN latest_prices lp
      ON lp.symbol = i.symbol
    LEFT JOIN LATERAL (
      SELECT close
      FROM ohlcv_1d
      WHERE ohlcv_1d.symbol = i.symbol
      ORDER BY date DESC
      LIMIT 1
    ) d ON true
    WHERE i.symbol IN (${sql.join(missing)})
  `.execute(db);

  for (const row of rows) {
    result.set(row.symbol, toFallbackQuote(row, context.session));
  }
  return result;
}

export async function loadQuotesSnapshot(
  options: QuotesLookupOptions,
  query: { readonly symbols?: string | undefined; readonly group?: string | undefined },
  userId: string | undefined,
): Promise<{
  readonly quotes: QuoteWithFreshness[];
  readonly session: SessionPhase;
  readonly priceScales: Record<string, number>;
}> {
  const { db, redis, clock, log } = options;
  const { phase: session } = await readSysState(redis, log);
  const requested =
    query.group !== undefined
      ? await resolveGroupSymbols(db, query.group, userId)
      : parseRequestedSymbols(query.symbols ?? "");
  // VN30F1M/VN30F2M are aliases: read the front-month contract, answer under the alias.
  const now = clock();
  const symbolList = await Promise.all(requested.map((symbol) => resolveActualSymbol(db, symbol, now)));
  const [cached, actualScales, freshnessBySymbol] = await Promise.all([
    readValkeyQuotes(redis, symbolList, log),
    loadInstrumentScales(db, symbolList),
    readSymbolFreshness(redis, symbolList, log),
  ]);
  const missing = symbolList.filter((symbol) => !cached.has(symbol));
  const fallbacks = await loadFallbackQuotes(db, missing, {
    tradingDate: vnTradingDate(now),
    session,
  });
  const quotes: QuoteWithFreshness[] = [];
  const priceScales: Record<string, number> = {};
  requested.forEach((symbol, index) => {
    const actual = symbolList[index] ?? symbol;
    const quote = cached.get(actual) ?? fallbacks.get(actual);
    if (quote !== undefined) {
      const normalized = actual === symbol ? quote : { ...quote, sym: symbol };
      const freshness = freshnessBySymbol.get(actual);
      quotes.push(freshness === undefined ? normalized : { ...normalized, freshness });
    }
    const scale = actualScales[actual];
    if (scale !== undefined) priceScales[symbol] = scale;
  });
  return { quotes, session, priceScales };
}

function extractQuoteTimestamp(raw: unknown, log: WarnLogger): number {
  if (typeof raw !== "string") return 0;
  const parsed = parseValkeyJson(raw, { key: "quote:*", log }) as { ts?: unknown } | undefined;
  return typeof parsed?.ts === "number" ? parsed.ts : 0;
}

const QUOTE_PREFIX = "quote:";
const QUOTE_KEY_PATTERN = `${QUOTE_PREFIX}*`;
const SCAN_BATCH = 1000;

/** SCAN, not KEYS: KEYS blocks Valkey for the whole keyspace walk. Callers cache the result (I-8). */
export async function readLatestQuoteTimestamp(
  redis: Pick<Redis, "scan" | "pipeline">,
  log: WarnLogger,
): Promise<number> {
  let latest = 0;
  let cursor = "0";
  do {
    const [nextCursor, keys] = await redis.scan(cursor, "MATCH", QUOTE_KEY_PATTERN, "COUNT", SCAN_BATCH);
    cursor = nextCursor;
    const vnKeys = keys.filter((key) => splitMarketSymbol(key.slice(QUOTE_PREFIX.length)).market === "vn");
    if (vnKeys.length === 0) continue;
    const pipe = redis.pipeline();
    for (const key of vnKeys) pipe.hget(key, "json");
    for (const [, raw] of (await pipe.exec()) ?? []) {
      latest = Math.max(latest, extractQuoteTimestamp(raw, log));
    }
  } while (cursor !== "0");
  return latest;
}

export async function loadSessionStatus(
  options: QuotesLookupOptions,
  readLatestQuoteTs: () => Promise<number>,
): Promise<SessionResponse> {
  const { redis, clock, log } = options;
  const now = clock();
  const { phase, source } = await readSysState(redis, log);
  const latestQuoteTs = await readLatestQuoteTs();
  const delayMs = latestQuoteTs > 0 ? Math.max(0, now.getTime() - latestQuoteTs) : 0;
  return {
    phase,
    tradingDate: vnTradingDate(now),
    source,
    delayMs,
  };
}
