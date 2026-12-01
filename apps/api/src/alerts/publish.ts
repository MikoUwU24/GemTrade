import { ALERTS_CHANGED_CHANNEL, type AlertChangeEvent } from "@gemtrade/contracts";
import type { Redis } from "ioredis";

export async function publishAlertChange(redis: Redis, event: AlertChangeEvent): Promise<void> {
  await redis.publish(ALERTS_CHANGED_CHANNEL, JSON.stringify(event));
}
