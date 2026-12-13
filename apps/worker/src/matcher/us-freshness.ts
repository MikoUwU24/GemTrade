import { type FreshnessClass, freshnessClassSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { BarFeed } from "@gemtrade/trading-core";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import type { WorkerLogger } from "../publish.js";
import type { BarStreamKind } from "./bar-stream.js";

const US_REALTIME_GROUP = "US_REALTIME";

type FreshnessLookup = FreshnessClass | "invalid" | null;

async function readFreshnessClass(
  redis: Pick<Redis, "hget">,
  symbol: string,
  log: WorkerLogger,
): Promise<FreshnessLookup> {
  const raw = await redis.hget(`fresh:${symbol}`, "class");
  if (raw === null) return null;
  const parsed = freshnessClassSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  log.warn({ symbol, raw }, "malformed fresh:{sym}.class in Valkey; skipping US bar");
  return "invalid";
}

async function isUsRealtimeMember(db: Kysely<DB>, symbol: string): Promise<boolean> {
  const row = await db
    .selectFrom("instrument_groups")
    .select("symbol")
    .where("code", "=", US_REALTIME_GROUP)
    .where("symbol", "=", symbol)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Decides the matching feed (`iex` for 1m realtime, `sip` for 15m delayed) or `null` to skip.
 * - `lost` or malformed freshness -> skip on both streams (RF7: no fill, no expiry before close).
 * - `1m` stream -> `iex` iff realtime (`fresh:{sym}.class === "realtime"`, or absent & in `US_REALTIME`).
 * - `15m` stream -> `sip` iff delayed (`fresh:{sym}.class === "delayed"`, or absent & not in `US_REALTIME`).
 */
export async function resolveUsBarFeed(
  deps: { readonly db: Kysely<DB>; readonly redis: Pick<Redis, "hget">; readonly log: WorkerLogger },
  input: { readonly symbol: string; readonly streamKind: BarStreamKind },
): Promise<BarFeed | null> {
  const freshnessClass = await readFreshnessClass(deps.redis, input.symbol, deps.log);
  if (freshnessClass === "lost") {
    deps.log.warn(
      { symbol: input.symbol, streamKind: input.streamKind },
      "skipping US bar because symbol freshness is lost",
    );
    return null;
  }
  if (freshnessClass === "invalid") {
    return null;
  }
  if (input.streamKind === "1m") {
    if (freshnessClass === "realtime") return "iex";
    if (freshnessClass === "delayed") return null;
    return (await isUsRealtimeMember(deps.db, input.symbol)) ? "iex" : null;
  }
  if (freshnessClass === "delayed") return "sip";
  if (freshnessClass === "realtime") return null;
  return (await isUsRealtimeMember(deps.db, input.symbol)) ? null : "sip";
}
