import { afterEach, describe, expect, it, vi } from "vitest";

import { startSettlementTimer } from "./settlement-timer.js";

const INTERVAL_MS = 1000;

afterEach(() => {
  vi.useRealTimers();
});

describe("startSettlementTimer (review I5)", () => {
  it("logs a failed settlement check instead of leaving an unhandled rejection", async () => {
    vi.useFakeTimers();
    const error = vi.fn();
    const onMarketTime = vi.fn(async () => {
      throw new Error("db down");
    });
    const timer = startSettlementTimer({
      settlement: { onMarketTime },
      now: () => new Date(0),
      log: { info: vi.fn(), warn: vi.fn(), error, debug: vi.fn() },
      intervalMs: INTERVAL_MS,
    });
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    clearInterval(timer);

    expect(onMarketTime).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
