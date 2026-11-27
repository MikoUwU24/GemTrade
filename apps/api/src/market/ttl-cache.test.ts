import { describe, expect, it } from "vitest";

import { FakeClock } from "../auth/test-support.js";
import { TtlCache } from "./ttl-cache.js";

const TTL_MS = 5000;
const JUST_UNDER_TTL_MS = 4999;
const SECOND_VALUE = 2;

describe("TtlCache (I-8)", () => {
  it("loads once per TTL window and shares a concurrent in-flight load", async () => {
    const clock = new FakeClock(new Date("2026-11-24T03:00:00Z"));
    let loads = 0;
    const cache = new TtlCache({ ttlMs: TTL_MS, clock: clock.now, load: async () => ++loads });

    expect(await Promise.all([cache.read(), cache.read()])).toEqual([1, 1]);
    clock.advance(JUST_UNDER_TTL_MS);
    expect(await cache.read()).toBe(1);
    clock.advance(1);
    expect(await cache.read()).toBe(SECOND_VALUE);
  });

  it("does not cache a failed load", async () => {
    const clock = new FakeClock(new Date("2026-11-24T03:00:00Z"));
    let failNext = true;
    const cache = new TtlCache({
      ttlMs: TTL_MS,
      clock: clock.now,
      load: async () => {
        if (failNext) {
          failNext = false;
          throw new Error("simulated Valkey outage");
        }
        return 1;
      },
    });
    await expect(cache.read()).rejects.toThrow("simulated Valkey outage");
    expect(await cache.read()).toBe(1);
  });
});
