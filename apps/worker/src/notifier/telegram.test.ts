import { describe, expect, it, vi } from "vitest";

import type { WorkerLogger } from "../publish.js";
import { runTelegramBotSafely } from "./telegram.js";

describe("runTelegramBotSafely (R11)", () => {
  it("catches bot startup/polling errors and logs without rethrowing", async () => {
    const errorLog = vi.fn();
    const log: WorkerLogger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: errorLog,
    };
    const boom = new Error("409: Conflict: terminated by other getUpdates request");

    await expect(
      runTelegramBotSafely(() => Promise.reject(boom), log),
    ).resolves.toBeUndefined();

    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({ err: boom }),
      expect.stringContaining("telegram bot"),
    );
  });
});
