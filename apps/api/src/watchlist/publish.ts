import { type UserEvent, userEventSchema } from "@gemtrade/contracts";
import type { FastifyRequest } from "fastify";
import type { Redis } from "ioredis";

import { requireAuth } from "../auth/session.js";

const PUBLISH_TIMEOUT_MS = 1000;

export function userChannel(userId: string): string {
  return `user:${userId}`;
}

/** Validates the payload against the shared contract so the WS gateway can trust what it forwards. */
export async function publishUserEvent(redis: Redis, userId: string, event: UserEvent): Promise<void> {
  await redis.publish(userChannel(userId), JSON.stringify(userEventSchema.parse(event)));
}

// The change is already committed, so a Valkey outage must not fail the request (ADR-12).
export async function announceUserEvent(redis: Redis, request: FastifyRequest, event: UserEvent): Promise<void> {
  const { userId } = requireAuth(request);
  try {
    // ioredis queues commands while disconnected; without a cap the response would hang.
    await withTimeout(publishUserEvent(redis, userId, event), PUBLISH_TIMEOUT_MS);
  } catch (error) {
    request.log.warn({ err: error, userId, event }, "user event publish failed; clients will not see the change live");
  }
}

async function withTimeout<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${milliseconds} ms`)), milliseconds);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}
