import { describe, expect, it } from "vitest";

import { reconnectDelay } from "./reconnect-delay";

const MIN_ATTEMPT_0 = 700;
const MAX_ATTEMPT_0 = 1300;
const MIN_ATTEMPT_10 = 21_000;
const MAX_ATTEMPT_10 = 39_000;
const HIGH_ATTEMPT = 10;
const MID_RANDOM = 0.5;
const ONE_SECOND_MS = 1000;
const THIRTY_SECONDS_MS = 30_000;

describe("reconnectDelay", () => {
  it("keeps attempt 0 in [700, 1300] ms and caps attempt 10 in [21000, 39000] ms", () => {
    expect(reconnectDelay(0, () => 0)).toBe(MIN_ATTEMPT_0);
    expect(reconnectDelay(0, () => 1)).toBe(MAX_ATTEMPT_0);
    expect(reconnectDelay(0, () => MID_RANDOM)).toBe(ONE_SECOND_MS);

    expect(reconnectDelay(HIGH_ATTEMPT, () => 0)).toBe(MIN_ATTEMPT_10);
    expect(reconnectDelay(HIGH_ATTEMPT, () => 1)).toBe(MAX_ATTEMPT_10);
    expect(reconnectDelay(HIGH_ATTEMPT, () => MID_RANDOM)).toBe(THIRTY_SECONDS_MS);
  });
});
