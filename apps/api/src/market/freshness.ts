import {
  type Freshness,
  type FreshnessClass,
  freshnessClassSchema,
  freshnessSchema,
  type Market,
  type MarketStatusValue,
  marketStatusValueSchema,
  splitMarketSymbol,
} from "@gemtrade/contracts";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";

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

/** Reads `market:{market}:status` ('open' | 'closed' | 'degraded') from Valkey. */
export async function readMarketStatus(
  redis: Pick<Redis, "get">,
  market: Market,
  log: FreshnessLogger,
): Promise<MarketStatusValue | null> {
  const raw = await redis.get(`market:${market}:status`);
  if (raw === null) return null;
  const parsed = marketStatusValueSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  log.warn({ market, raw }, "malformed market status in Valkey; ignoring");
  return null;
}
