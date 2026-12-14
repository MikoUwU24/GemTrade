import { CSV_EXPORTS_PER_DAY, MARKET_TIME_ZONE } from "@gemtrade/contracts";
import { tradingDateOf, zonedMidnightMs } from "@gemtrade/trading-core";
import type { Redis } from "ioredis";

const DAY_MS = 86_400_000;
const SLACK_MS = 3_600_000;
const MS_PER_SECOND = 1000;

interface QuotaInput {
  readonly userId: string;
  readonly now: Date;
}

function quotaKey({ userId, now }: QuotaInput): string {
  return `export:${userId}:${tradingDateOf(now)}`;
}

function endOfVnDaySeconds(now: Date): number {
  const vnMidnightUtc = zonedMidnightMs(tradingDateOf(now, MARKET_TIME_ZONE.vn), MARKET_TIME_ZONE.vn);
  return Math.ceil((vnMidnightUtc + DAY_MS + SLACK_MS) / MS_PER_SECOND);
}

export async function readExportsLeft(redis: Redis, input: QuotaInput): Promise<number> {
  const used = Number((await redis.get(quotaKey(input))) ?? 0);
  return Math.max(0, CSV_EXPORTS_PER_DAY - used);
}

/** BR-142: counts the request before streaming, so a failed download still uses a slot. */
export async function takeExportSlot(redis: Redis, input: QuotaInput): Promise<{ allowed: boolean; used: number }> {
  const key = quotaKey(input);
  const [[, used]] = (await redis.multi().incr(key).expireat(key, endOfVnDaySeconds(input.now)).exec()) as [[null, number]];
  return { allowed: used <= CSV_EXPORTS_PER_DAY, used };
}
