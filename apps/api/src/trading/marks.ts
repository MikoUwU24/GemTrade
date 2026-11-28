import { quoteSchema } from "@gemtrade/contracts";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";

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
