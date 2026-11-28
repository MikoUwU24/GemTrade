import type { RuleSet } from "@gemtrade/trading-core";
import { describe, expect, it, vi } from "vitest";

import { createRulesMemo } from "./rules-memo.js";

const RULES = { marker: "rules" } as unknown as RuleSet;
const TRADING_DATE = "2026-11-24";

function recordingLog() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

describe("createRulesMemo", () => {
  it("memoises a successful load per trading date", async () => {
    const load = vi.fn(async () => RULES);
    const rules = createRulesMemo({ load, log: recordingLog() });

    await expect(rules(TRADING_DATE)).resolves.toBe(RULES);
    await expect(rules(TRADING_DATE)).resolves.toBe(RULES);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("evicts a rejected load, logs it and loads again on the next call (C1)", async () => {
    const load = vi
      .fn<(tradingDate: string) => Promise<RuleSet>>()
      .mockRejectedValueOnce(new Error("connection terminated"))
      .mockResolvedValueOnce(RULES);
    const log = recordingLog();
    const rules = createRulesMemo({ load, log });

    await expect(rules(TRADING_DATE)).rejects.toThrow("connection terminated");
    await expect(rules(TRADING_DATE)).resolves.toBe(RULES);
    const expectedLoads = 2;
    expect(load).toHaveBeenCalledTimes(expectedLoads);
    expect(log.error).toHaveBeenCalledTimes(1);
  });
});
