import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";

import { silentLog } from "./matcher/test-support.js";
import { publishFxOrderChanged } from "./publish.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const ORDER_ID = "00000000-0000-4000-8000-000000000002";

function fakeRedis(publish: (channel: string, message: string) => Promise<number>): Redis {
  return { publish } as unknown as Redis;
}

describe("publishFxOrderChanged", () => {
  it("publishes fx_order_changed on the owner's user channel", async () => {
    const publish = vi.fn(async () => 1);

    await publishFxOrderChanged({
      redis: fakeRedis(publish),
      event: { userId: USER_ID, orderId: ORDER_ID, status: "filled" },
      log: silentLog,
    });

    expect(publish).toHaveBeenCalledWith(
      `user:${USER_ID}`,
      JSON.stringify({ evt: "fx_order_changed", id: ORDER_ID, status: "filled" }),
    );
  });

  it("skips orders whose account has no user and only warns when Valkey fails", async () => {
    const publish = vi.fn(async () => {
      throw new Error("valkey down");
    });
    const warn = vi.fn();

    await publishFxOrderChanged({
      redis: fakeRedis(publish),
      event: { userId: null, orderId: ORDER_ID, status: "expired" },
      log: { ...silentLog, warn },
    });
    expect(publish).not.toHaveBeenCalled();

    await publishFxOrderChanged({
      redis: fakeRedis(publish),
      event: { userId: USER_ID, orderId: ORDER_ID, status: "expired" },
      log: { ...silentLog, warn },
    });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ orderId: ORDER_ID }), "failed to publish fx_order_changed");
  });
});
