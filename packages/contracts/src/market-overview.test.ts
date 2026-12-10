import { describe, expect, it } from "vitest";

import { TOP_MOVER_MIN_VALUE_VND, VOLUME_SPIKE_K, volumeSpikesQuerySchema } from "./market-overview.js";

const EXPECTED_K = 2;
const ONE_BILLION_VND = 1_000_000_000;

describe("market overview contract (F-22)", () => {
  it("uses k = 2 by default and the 1 billion VND mover threshold (BR-121)", () => {
    expect(volumeSpikesQuerySchema.parse({ group: "HOSE" })).toEqual({ group: "HOSE", k: VOLUME_SPIKE_K });
    expect(VOLUME_SPIKE_K).toBe(EXPECTED_K);
    expect(TOP_MOVER_MIN_VALUE_VND).toBe(ONE_BILLION_VND);
  });

  it("refuses an unknown group and k below 1", () => {
    expect(volumeSpikesQuerySchema.safeParse({ group: "XYZ" }).success).toBe(false);
    expect(volumeSpikesQuerySchema.safeParse({ group: "HOSE", k: "0.5" }).success).toBe(false);
  });
});
