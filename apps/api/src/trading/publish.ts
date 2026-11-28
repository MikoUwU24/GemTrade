import {
  type OrderStatus,
  TRADE_ORDERS_CHANNEL,
  tradeOrderEventSchema,
} from "@gemtrade/contracts";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";

import { publishUserEvent } from "../watchlist/publish.js";

const PUBLISH_TIMEOUT_MS = 1000;

async function withTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Publish timed out after ${String(ms)} ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function publishOrderPlaced(input: {
  readonly redis: Redis;
  readonly userId: string;
  readonly orderId: string;
  readonly status: OrderStatus;
  readonly log: FastifyBaseLogger;
}): Promise<void> {
  const payload = JSON.stringify(tradeOrderEventSchema.parse({ v: 1, orderId: input.orderId }));
  try {
    await withTimeout(
      Promise.all([
        input.redis.publish(TRADE_ORDERS_CHANNEL, payload),
        publishUserEvent(input.redis, input.userId, {
          evt: "order_changed",
          id: input.orderId,
          status: input.status,
        }),
      ]),
      PUBLISH_TIMEOUT_MS,
    );
  } catch (error) {
    input.log.warn({ err: error, orderId: input.orderId }, "failed to publish order placed events");
  }
}

export async function publishOrderChanged(input: {
  readonly redis: Redis;
  readonly userId: string;
  readonly orderId: string;
  readonly status: OrderStatus;
  readonly log: FastifyBaseLogger;
}): Promise<void> {
  try {
    await withTimeout(
      publishUserEvent(input.redis, input.userId, {
        evt: "order_changed",
        id: input.orderId,
        status: input.status,
      }),
      PUBLISH_TIMEOUT_MS,
    );
  } catch (error) {
    input.log.warn({ err: error, orderId: input.orderId }, "failed to publish order_changed event");
  }
}
