import { type UserEvent, userEventSchema } from "@gemtrade/contracts";
import type { Redis } from "ioredis";

export function userChannel(userId: string): string {
  return `user:${userId}`;
}

/** Validates the payload against the shared contract so the WS gateway can trust what it forwards. */
export async function publishUserEvent(redis: Redis, userId: string, event: UserEvent): Promise<void> {
  await redis.publish(userChannel(userId), JSON.stringify(userEventSchema.parse(event)));
}
