import type { Redis } from "ioredis";

export const ALERTS_CHANGED_CHANNEL = "alerts:changed";

type AlertChangeOp = "upsert" | "delete";

export interface AlertChangeEvent {
  readonly id: string;
  readonly op: AlertChangeOp;
}

export async function publishAlertChange(redis: Redis, event: AlertChangeEvent): Promise<void> {
  await redis.publish(ALERTS_CHANGED_CHANNEL, JSON.stringify(event));
}
