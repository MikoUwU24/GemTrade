import { describe, expect, it } from "vitest";

import { backpressureAction, ONE_MEGABYTE_BYTES } from "./backpressure.js";

const OVER_ONE_MB = 1_153_433;
const OVER_FOUR_MB = 4_299_161;
const START_MS = 1000;
const TEN_SECONDS_MS = 10_000;
const JUST_UNDER_TEN_SECONDS_MS = 9900;

describe("backpressureAction", () => {
  it("returns send below 1 MB, skip-market at 1.1 MB, and close-4008 after 10 s over 4 MB", () => {
    expect(backpressureAction(ONE_MEGABYTE_BYTES, null, 0)).toEqual({
      action: "send",
      overFourMbSinceMs: null,
    });
    expect(backpressureAction(OVER_ONE_MB, null, 0)).toEqual({
      action: "skip-market",
      overFourMbSinceMs: null,
    });

    const firstOverFour = backpressureAction(OVER_FOUR_MB, null, START_MS);
    expect(firstOverFour).toEqual({ action: "skip-market", overFourMbSinceMs: START_MS });

    const almostTenSeconds = backpressureAction(
      OVER_FOUR_MB,
      firstOverFour.overFourMbSinceMs,
      START_MS + JUST_UNDER_TEN_SECONDS_MS,
    );
    expect(almostTenSeconds).toEqual({ action: "skip-market", overFourMbSinceMs: START_MS });

    const tenSeconds = backpressureAction(
      OVER_FOUR_MB,
      firstOverFour.overFourMbSinceMs,
      START_MS + TEN_SECONDS_MS,
    );
    expect(tenSeconds).toEqual({ action: "close-4008", overFourMbSinceMs: START_MS });
  });
});
