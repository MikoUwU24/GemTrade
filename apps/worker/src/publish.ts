import { type OrderStatus, userEventSchema } from "@gemtrade/contracts";
import type { Redis } from "ioredis";

export interface WorkerLogger {
  info(data: unknown, message?: string): void;
  warn(data: unknown, message?: string): void;
  error(data: unknown, message?: string): void;
  debug(data: unknown, message?: string): void;
}

const PUBLISH_TIMEOUT_MS = 1000;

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
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      input.redis.publish(`user:${input.userId}`, payload),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Worker publish timed out")), PUBLISH_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    input.log.warn({ err: error, orderId: input.orderId }, "failed to publish order_changed");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
