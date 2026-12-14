import {
  type Freshness,
  type FreshnessClass,
  freshnessClassSchema,
  freshnessSchema,
  MARKET_TIME_ZONE,
  type MarketStatusValue,
  marketStatusValueSchema,
  splitMarketSymbol,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { deriveMarketStatus, tradingDateOf } from "@gemtrade/trading-core";
import { loadMarketSessionWindow } from "@gemtrade/trading-store";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

export type FreshnessLogger = Pick<FastifyBaseLogger, "warn">;

function isNonEmptyRecord(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && Object.keys(value).length > 0;
}

/** Reads `fresh:{sym}` hashes from Valkey for US symbols; returns an empty map when no US symbols are requested. */
export async function readSymbolFreshness(
  redis: Pick<Redis, "pipeline">,
  symbols: readonly string[],
  log: FreshnessLogger,
): Promise<Map<string, Freshness>> {
  const result = new Map<string, Freshness>();
  const usSymbols = [...new Set(symbols.filter((symbol) => splitMarketSymbol(symbol).market === "us"))];
  if (usSymbols.length === 0) return result;

  try {
    const pipe = redis.pipeline();
    for (const symbol of usSymbols) {
      pipe.hgetall(`fresh:${symbol}`);
    }
    const responses = await pipe.exec();
    if (responses === null) return result;

    responses.forEach(([error, raw], index) => {
      const symbol = usSymbols[index];
      if (symbol === undefined) return;
      if (error !== null) {
        log.warn({ err: error, symbol }, "failed to read freshness hash from Valkey; omitting freshness");
        return;
      }
      if (!isNonEmptyRecord(raw)) return;
      const parsed = freshnessSchema.safeParse({ class: raw["class"], asOf: raw["asOf"] });
      if (parsed.success) {
        result.set(symbol, parsed.data);
      } else {
        log.warn({ symbol, raw }, "malformed freshness hash in Valkey; omitting freshness");
      }
    });
  } catch (error) {
    log.warn({ err: error, count: usSymbols.length }, "Valkey error while reading freshness hashes; omitting freshness");
  }
  return result;
}

/** Reads `fresh:{sym}.class` directly so `lost` is detected even when `asOf` was never populated. */
export async function readSymbolFreshnessClass(
  redis: Pick<Redis, "hget">,
  symbol: string,
  log: FreshnessLogger,
): Promise<FreshnessClass | null> {
  const raw = await redis.hget(`fresh:${symbol}`, "class");
  if (raw === null) return null;
  const parsed = freshnessClassSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  log.warn({ symbol, raw }, "malformed freshness class in Valkey; ignoring");
  return null;
}

function parseLastOk(raw: string | null, log: FreshnessLogger): Date | null {
  if (raw === null) return null;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    log.warn({ raw }, "malformed market:us:last_ok in Valkey; treating as missing");
    return null;
  }
  return new Date(ms);
}

/**
 * US market status (BR-176) derived from `trading_calendar` (market `us`) plus `market:us:status` and
 * `market:us:last_ok`, so a dead or never-started `ingest-us` reads as `degraded` 30 minutes into the
 * session instead of leaving a stale `open` in place (I3).
 */
export async function readUsMarketStatus(
  deps: { readonly db: Kysely<DB>; readonly redis: Pick<Redis, "mget">; readonly log: FreshnessLogger },
  now: Date,
): Promise<MarketStatusValue> {
  const tradingDate = tradingDateOf(now, MARKET_TIME_ZONE.us);
  const [session, [rawStatus, rawLastOk]] = await Promise.all([
    loadMarketSessionWindow(deps.db, { market: "us", tradingDate }),
    deps.redis.mget("market:us:status", "market:us:last_ok"),
  ]);
  const stored = marketStatusValueSchema.safeParse(rawStatus);
  if (rawStatus !== null && rawStatus !== undefined && !stored.success) {
    deps.log.warn({ raw: rawStatus }, "malformed market:us:status in Valkey; ignoring");
  }
  return deriveMarketStatus({
    storedStatus: stored.success ? stored.data : null,
    lastOk: parseLastOk(rawLastOk ?? null, deps.log),
    session,
    at: now,
  });
}
