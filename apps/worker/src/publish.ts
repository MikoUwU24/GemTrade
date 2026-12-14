import { type FxOrderStatus, type NotificationType, type OrderStatus, userEventSchema } from "@gemtrade/contracts";
import { publishNotification } from "@gemtrade/notification-store";
import type { Redis } from "ioredis";

export interface WorkerLogger {
  info(data: unknown, message?: string): void;
  warn(data: unknown, message?: string): void;
  error(data: unknown, message?: string): void;
  debug(data: unknown, message?: string): void;
}

const PUBLISH_TIMEOUT_MS = 1000;

async function withPublishTimeout(task: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Worker publish timed out")), PUBLISH_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function publishOrderChanged(input: {
  readonly redis: Redis;
  readonly userId: string | null;
  readonly orderId: string;
  readonly status: OrderStatus;
  readonly log: WorkerLogger;
}): Promise<void> {
  if (input.userId === null) return;
  const payload = JSON.stringify(
    userEventSchema.parse({ evt: "order_changed", id: input.orderId, status: input.status }),
  );
  try {
    await withPublishTimeout(input.redis.publish(`user:${input.userId}`, payload));
  } catch (error) {
    input.log.warn({ err: error, orderId: input.orderId }, "failed to publish order_changed");
  }
}

export async function publishFxOrderChanged(input: {
  readonly redis: Redis;
  readonly event: { readonly userId: string | null; readonly orderId: string; readonly status: FxOrderStatus };
  readonly log: WorkerLogger;
}): Promise<void> {
  const { userId, orderId, status } = input.event;
  if (userId === null) return;
  const payload = JSON.stringify(userEventSchema.parse({ evt: "fx_order_changed", id: orderId, status }));
  try {
    await withPublishTimeout(input.redis.publish(`user:${userId}`, payload));
  } catch (error) {
    input.log.warn({ err: error, orderId }, "failed to publish fx_order_changed");
  }
}

export async function publishUserNotification(input: {
  readonly redis: Redis;
  readonly userId: string | null;
  readonly notificationId: string | null;
  readonly type: NotificationType;
  readonly log: WorkerLogger;
}): Promise<void> {
  if (input.userId === null || input.notificationId === null) return;
  try {
    await withPublishTimeout(
      publishNotification(input.redis, {
        userId: input.userId,
        id: input.notificationId,
        type: input.type,
      }),
    );
  } catch (error) {
    input.log.warn(
      { err: error, notificationId: input.notificationId, type: input.type },
      "failed to publish notification",
    );
  }
}
