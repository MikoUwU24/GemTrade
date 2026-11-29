import { quoteSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

export async function readMarkPrices(
  redis: Redis,
  symbols: readonly string[],
  log?: FastifyBaseLogger,
): Promise<Map<string, number>> {
  const marks = new Map<string, number>();
  if (symbols.length === 0) {
    return marks;
  }
  const pipeline = redis.pipeline();
  for (const symbol of symbols) {
    pipeline.hget(`quote:${symbol}`, "json");
  }
  const results = await pipeline.exec();
  if (results === null) {
    return marks;
  }
  for (let index = 0; index < symbols.length; index += 1) {
    const symbol = symbols[index]!;
    const entry = results[index];
    if (entry === undefined || entry[0] !== null || typeof entry[1] !== "string") {
      continue;
    }
    try {
      const parsed = quoteSchema.safeParse(JSON.parse(entry[1]));
      if (parsed.success && parsed.data.px > 0) {
        marks.set(symbol, parsed.data.px);
      }
    } catch (error) {
      log?.warn({ err: error, symbol }, "malformed quote json in readMarkPrices");
    }
  }
  return marks;
}

async function readReferenceMarks(
  db: Kysely<DB>,
  input: { readonly symbols: readonly string[]; readonly tradingDate: string },
): Promise<Map<string, number>> {
  if (input.symbols.length === 0) return new Map();
  const rows = await db
    .selectFrom("reference_prices")
    .select(["symbol", "ref"])
    .where("symbol", "in", [...input.symbols])
    .where("trading_date", "=", input.tradingDate)
    .execute();
  return new Map(rows.filter((row) => row.ref > 0).map((row) => [row.symbol, row.ref]));
}

/**
 * Futures mark prices (Ruling 11): `quote:{sym}.px`, else today's `reference_prices.ref`.
 * Symbols with neither are absent, so trading-core falls back to `last_settle ?? avg`.
 * Order placement and the account screen both use this, so the margin a user sees is the
 * margin that is enforced.
 */
export async function readFuturesMarks(
  deps: { readonly db: Kysely<DB>; readonly redis: Redis; readonly log?: FastifyBaseLogger },
  input: { readonly symbols: readonly string[]; readonly tradingDate: string },
): Promise<ReadonlyMap<string, number>> {
  const quoteMarks = await readMarkPrices(deps.redis, input.symbols, deps.log);
  const unquoted = input.symbols.filter((symbol) => !quoteMarks.has(symbol));
  const referenceMarks = await readReferenceMarks(deps.db, { symbols: unquoted, tradingDate: input.tradingDate });
  return new Map([...referenceMarks, ...quoteMarks]);
}

export async function listOpenFuturesSymbols(db: Kysely<DB>, accountId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("futures_positions")
    .select("symbol")
    .where("account_id", "=", accountId)
    .where("net_qty", "<>", 0)
    .execute();
  return rows.map((row) => row.symbol);
}
