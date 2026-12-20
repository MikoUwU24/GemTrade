import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { z } from "zod";

export interface ReadThroughDeps {
  readonly redis: Pick<Redis, "get" | "set">;
  readonly log: Pick<FastifyBaseLogger, "warn">;
}

async function readCached<T>(deps: ReadThroughDeps, key: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    const raw = await deps.redis.get(key);
    if (raw === null) return null;
    const parsed = schema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
    deps.log.warn({ key }, "cached value does not match its schema; recomputing");
  } catch (error) {
    deps.log.warn({ err: error, key }, "Valkey cache read failed; computing from the database");
  }
  return null;
}

/** Valkey is only a speed-up here: any cache error is logged and the value is loaded instead (H8). */
export async function readThrough<T>(
  deps: ReadThroughDeps,
  input: { readonly key: string; readonly ttlSeconds: number; readonly schema: z.ZodType<T>; readonly load: () => Promise<T> },
): Promise<T> {
  const { key, ttlSeconds, schema, load } = input;
  const cached = await readCached(deps, key, schema);
  if (cached !== null) return cached;
  const value = await load();
  try {
    await deps.redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch (error) {
    deps.log.warn({ err: error, key }, "Valkey cache write failed; the next request computes again");
  }
  return value;
}
