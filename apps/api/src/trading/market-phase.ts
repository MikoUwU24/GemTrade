import {
  type InternationalMarket,
  isInternationalMarket,
  type Market,
  type SessionPhase,
  sessionPhaseSchema,
} from "@gemtrade/contracts";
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

/** International markets: CONT inside `[opens_at, closes_at)` of `trading_calendar`, CLOSED in the intraday break (D6). */
async function readCalendarMarketPhase(db: Kysely<DB>, input: { readonly market: InternationalMarket; readonly now: Date }): Promise<SessionPhase> {
  const { market, now } = input;
  const row = await db
    .selectFrom("trading_calendar")
    .select(["break_starts_at", "break_ends_at"])
    .where("market", "=", market)
    .where("is_trading_day", "=", true)
    .where("opens_at", "is not", null)
    .where("closes_at", "is not", null)
    .where("opens_at", "<=", now)
    .where("closes_at", ">", now)
    .limit(1)
    .executeTakeFirst();
  if (row === undefined) return "CLOSED";
  const inBreak =
    row.break_starts_at !== null && row.break_ends_at !== null && row.break_starts_at <= now && now < row.break_ends_at;
  return inBreak ? "CLOSED" : "CONT";
}

/** Market-aware session phase: VN reads Valkey sys:state; international markets read trading_calendar. */
export async function marketPhase(
  deps: MarketPhaseDeps,
  input: { readonly market: Market; readonly exchange: string; readonly now: Date },
): Promise<SessionPhase> {
  if (isInternationalMarket(input.market)) {
    return readCalendarMarketPhase(deps.db, { market: input.market, now: input.now });
  }
  return readMarketPhase(deps.redis, input.exchange, deps.log);
}
