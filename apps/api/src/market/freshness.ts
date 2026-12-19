import {
  type Freshness,
  type FreshnessClass,
  freshnessClassSchema,
  freshnessSchema,
  type InternationalMarket,
  isInternationalMarket,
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

/** Reads `fresh:{sym}` hashes from Valkey for international symbols; empty when none is requested. */
export async function readSymbolFreshness(
  redis: Pick<Redis, "pipeline">,
  symbols: readonly string[],
  log: FreshnessLogger,
): Promise<Map<string, Freshness>> {
  const result = new Map<string, Freshness>();
  const internationalSymbols = [...new Set(symbols.filter((symbol) => isInternationalMarket(splitMarketSymbol(symbol).market)))];
  if (internationalSymbols.length === 0) return result;

  try {
    const pipe = redis.pipeline();
    for (const symbol of internationalSymbols) {
      pipe.hgetall(`fresh:${symbol}`);
    }
    const responses = await pipe.exec();
    if (responses === null) return result;

    responses.forEach(([error, raw], index) => {
      const symbol = internationalSymbols[index];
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
    log.warn({ err: error, count: internationalSymbols.length }, "Valkey error while reading freshness hashes; omitting freshness");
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

function parseLastOk(raw: string | null, context: { readonly market: InternationalMarket; readonly log: FreshnessLogger }): Date | null {
  if (raw === null) return null;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    context.log.warn({ raw, market: context.market }, "malformed market last_ok in Valkey; treating as missing");
    return null;
  }
  return new Date(ms);
}

type MarketStatusDeps = {
  readonly db: Kysely<DB>;
  readonly redis: Pick<Redis, "mget">;
  readonly log: FreshnessLogger;
};

/**
 * Market status (BR-176) of any international market from `trading_calendar` plus `market:{m}:status`
 * and `market:{m}:last_ok`, so a dead or never-started ingestor reads as `degraded` 30 session-minutes
 * into the session instead of leaving a stale `open` in place (I3). The TSE lunch break reads `closed`.
 */
export async function readMarketStatus(
  deps: MarketStatusDeps,
  input: { readonly market: InternationalMarket; readonly now: Date },
): Promise<MarketStatusValue> {
  const { market, now } = input;
  const tradingDate = tradingDateOf(now, MARKET_TIME_ZONE[market]);
  const [session, [rawStatus, rawLastOk]] = await Promise.all([
    loadMarketSessionWindow(deps.db, { market, tradingDate }),
    deps.redis.mget(`market:${market}:status`, `market:${market}:last_ok`),
  ]);
  const stored = marketStatusValueSchema.safeParse(rawStatus);
  if (rawStatus !== null && rawStatus !== undefined && !stored.success) {
    deps.log.warn({ raw: rawStatus, market }, "malformed market status in Valkey; ignoring");
  }
  return deriveMarketStatus({
    storedStatus: stored.success ? stored.data : null,
    lastOk: parseLastOk(rawLastOk ?? null, { market, log: deps.log }),
    session,
    at: now,
  });
}

export async function readUsMarketStatus(deps: MarketStatusDeps, now: Date): Promise<MarketStatusValue> {
  return readMarketStatus(deps, { market: "us", now });
}
