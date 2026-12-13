import type { Redis } from "ioredis";
import { expect, it, vi } from "vitest";

import { readLatestQuoteTimestamp } from "./quotes.js";

it("keeps the VN session timestamp when a newer US quote appears in the same or a later SCAN page", async () => {
  const vnTime = Date.parse("2030-01-07T07:30:00Z");
  const usTime = Date.parse("2030-01-07T15:30:00Z");
  const scan = vi.fn()
    .mockResolvedValueOnce(["1", ["quote:AAPL.US", "quote:FPT"]])
    .mockResolvedValueOnce(["0", ["quote:BRK.B.US"]]);
  const hget = vi.fn();
  const pipeline = vi.fn(() => {
    const keys: string[] = [];
    return {
      hget(key: string, field: string) {
        hget(key, field);
        keys.push(key);
      },
      exec: async () => keys.map((key) => [null, JSON.stringify({ ts: key === "quote:FPT" ? vnTime : usTime })]),
    };
  });
  const redis = { scan, pipeline } as unknown as Pick<Redis, "scan" | "pipeline">;
  expect(await readLatestQuoteTimestamp(redis, { warn: vi.fn() })).toBe(vnTime);
  expect(hget.mock.calls).toEqual([["quote:FPT", "json"]]);
  expect(pipeline).toHaveBeenCalledTimes(1);
});
