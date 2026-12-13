import { type Market, type SessionPhase, sessionPhaseSchema } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

export interface MarketPhaseDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly log: Pick<FastifyBaseLogger, "warn">;
}

export async function readMarketPhase(
  redis: Redis,
  exchange: string,
  log: Pick<FastifyBaseLogger, "warn">,
): Promise<SessionPhase> {
  const raw = await redis.hget("sys:state", `phase:${exchange}`);
  if (raw === null) {
    return "CLOSED";
  }
  try {
    const parsed = JSON.parse(raw) as { phase?: unknown };
    const result = sessionPhaseSchema.safeParse(parsed.phase);
    if (result.success) {
      return result.data;
    }
    log.warn({ exchange, raw }, "invalid phase in sys:state; defaulting to CLOSED");
    return "CLOSED";
  } catch (error) {
    log.warn({ err: error, exchange, raw }, "malformed phase JSON in sys:state; defaulting to CLOSED");
    return "CLOSED";
  }
}

async function readUsMarketPhase(db: Kysely<DB>, now: Date): Promise<SessionPhase> {
  const row = await db
    .selectFrom("trading_calendar")
    .select("date")
    .where("market", "=", "us")
    .where("is_trading_day", "=", true)
    .where("opens_at", "is not", null)
    .where("closes_at", "is not", null)
    .where("opens_at", "<=", now)
    .where("closes_at", ">", now)
    .limit(1)
    .executeTakeFirst();
  return row === undefined ? "CLOSED" : "CONT";
}

/** Market-aware session phase: VN reads Valkey sys:state; US evaluates trading_calendar [opens_at, closes_at). */
export async function marketPhase(
  deps: MarketPhaseDeps,
  input: { readonly market: Market; readonly exchange: string; readonly now: Date },
): Promise<SessionPhase> {
  if (input.market === "us") {
    return readUsMarketPhase(deps.db, input.now);
  }
  return readMarketPhase(deps.redis, input.exchange, deps.log);
}
