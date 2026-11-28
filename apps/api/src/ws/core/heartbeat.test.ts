import { describe, expect, it } from "vitest";

import { isIdle } from "./heartbeat.js";

const START_MS = 1000;
const IDLE_TIMEOUT_MS = 60_000;

describe("isIdle", () => {
  it("reports idle once 60 seconds have elapsed without activity", () => {
    expect(isIdle(START_MS, START_MS + IDLE_TIMEOUT_MS - 1)).toBe(false);
    expect(isIdle(START_MS, START_MS + IDLE_TIMEOUT_MS)).toBe(true);
  });
});
