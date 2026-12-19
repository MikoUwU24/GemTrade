import {
  type FreshnessClass,
  freshnessClassSchema,
  type InternationalMarket,
  marketStatusValueSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type BarFeed, isFeedStale, type SessionBounds } from "@gemtrade/trading-core";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import type { WorkerLogger } from "../publish.js";
import type { BarStreamKind } from "./bar-stream.js";

const US_REALTIME_GROUP = "US_REALTIME";

type FreshnessLookup = FreshnessClass | "invalid" | null;

interface FreshnessDeps {
  readonly db: Kysely<DB>;
  readonly redis: Pick<Redis, "hget">;
  readonly log: WorkerLogger;
}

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
 * Decides the matching feed of a US bar, or `null` to skip it.
 * - `lost` or malformed freshness -> skip on both streams (RF7: no fill).
 * - otherwise the stream sets the feed: `1m` -> `iex`, `15m` -> `sip`. The class does not route
 *   bars any more: each order's `matched_through` watermark (I4) makes sure a window delivered by
 *   both streams around a class switch is matched once, and that neither stream's bars are dropped.
 */
export async function resolveUsBarFeed(
  deps: FreshnessDeps,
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
  if (freshnessClass === "invalid") return null;
  return input.streamKind === "1m" ? "iex" : "sip";
}

/**
 * True when the symbol's orders match on 1m bars and so expire at the close (R14): class `realtime`,
 * or no usable class and a member of `US_REALTIME`. Everything else waits for its 15-minute bars.
 */
export async function isRealtimeUsSymbol(deps: FreshnessDeps, symbol: string): Promise<boolean> {
  const freshnessClass = await readFreshnessClass(deps.redis, symbol, deps.log);
  if (freshnessClass === "realtime") return true;
  if (freshnessClass === "delayed") return false;
  return isUsRealtimeMember(deps.db, symbol);
}

function parseIsoInstant(raw: string | null, context: { readonly key: string; readonly log: WorkerLogger }): Date | null {
  if (raw === null) return null;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    context.log.warn({ key: context.key, raw }, "malformed market last_ok in Valkey; treating as missing");
    return null;
  }
  return new Date(ms);
}

/** The last time the market's ingestor saw a healthy feed, or null when unset or malformed. */
export async function readMarketLastOk(
  deps: { readonly redis: Pick<Redis, "get">; readonly log: WorkerLogger },
  market: InternationalMarket,
): Promise<Date | null> {
  const key = `market:${market}:last_ok`;
  return parseIsoInstant(await deps.redis.get(key), { key, log: deps.log });
}

/**
 * BR-176 for the expiry clock: the session is degraded when the market's ingestor said so, or when
 * `market:{m}:last_ok` shows 30 minutes of silence in session time (a dead producer writes nothing).
 */
export async function isMarketSessionDegraded(
  deps: { readonly redis: Pick<Redis, "mget">; readonly log: WorkerLogger },
  input: { readonly market: InternationalMarket; readonly session: SessionBounds; readonly now: Date },
): Promise<boolean> {
  const lastOkKey = `market:${input.market}:last_ok`;
  const [rawStatus, rawLastOk] = await deps.redis.mget(`market:${input.market}:status`, lastOkKey);
  const status = marketStatusValueSchema.safeParse(rawStatus);
  if (status.success && status.data === "degraded") return true;
  const lastOk = parseIsoInstant(rawLastOk ?? null, { key: lastOkKey, log: deps.log });
  return isFeedStale({ lastOk, session: input.session, at: input.now });
}

export async function isUsSessionDegraded(
  deps: { readonly redis: Pick<Redis, "mget">; readonly log: WorkerLogger },
  input: { readonly session: SessionBounds; readonly now: Date },
): Promise<boolean> {
  return isMarketSessionDegraded(deps, { market: "us", ...input });
}
