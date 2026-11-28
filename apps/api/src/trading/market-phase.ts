import { type SessionPhase, sessionPhaseSchema } from "@gemtrade/contracts";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";

export async function readMarketPhase(
  redis: Redis,
  exchange: string,
  log: FastifyBaseLogger,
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
