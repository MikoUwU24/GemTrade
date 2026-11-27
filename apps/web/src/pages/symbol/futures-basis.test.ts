import { describe, expect, it } from "vitest";

import { futuresBasis } from "./futures-basis";

const FUTURES_PX = 18_180;
const INDEX_VALUE = 181_025;
const FUTURE_SCALE = 1;
const INDEX_SCALE = 2;
const EXPECTED_BASIS = 7.8;

describe("futuresBasis", () => {
  it("computes futures basis in points rounded to 1 decimal place (1818.0 vs 1810.25 -> 7.8)", () => {
    expect(
      futuresBasis(FUTURES_PX, INDEX_VALUE, { future: FUTURE_SCALE, index: INDEX_SCALE }),
    ).toBe(EXPECTED_BASIS);
  });
});
