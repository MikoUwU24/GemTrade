import { describe, expect, it } from "vitest";

import { TokenBucket } from "./rate-limiter.js";

const DEFAULT_LIMIT = 20;
const ONE_SECOND_MS = 1000;
const HALF_SECOND_MS = 500;
const TEN_TOKENS = 10;

describe("TokenBucket", () => {
  it("allows 20 commands in 1 second, rejects the 21st, and refills after 1 second", () => {
    const bucket = new TokenBucket();
    for (let index = 0; index < DEFAULT_LIMIT; index += 1) {
      expect(bucket.take(0)).toBe(true);
    }
    expect(bucket.take(0)).toBe(false);
    expect(bucket.take(HALF_SECOND_MS)).toBe(true);
    for (let index = 0; index < TEN_TOKENS - 1; index += 1) {
      expect(bucket.take(HALF_SECOND_MS)).toBe(true);
    }
    expect(bucket.take(HALF_SECOND_MS)).toBe(false);
    expect(bucket.take(HALF_SECOND_MS + ONE_SECOND_MS)).toBe(true);
  });
});
