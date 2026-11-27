import { describe, expect, it } from "vitest";

import { priceColor } from "./price-color";

const REF_PX = 100_000;
const CEIL_PX = 107_000;
const FLOOR_PX = 93_000;
const UP_PX = 102_000;
const DOWN_PX = 98_000;
const LIMITS = { ref: REF_PX, ceil: CEIL_PX, floor: FLOOR_PX };

describe("priceColor", () => {
  it("classifies ceil, floor, ref, up and down with ceil/floor taking priority", () => {
    expect(priceColor(CEIL_PX, LIMITS)).toBe("ceil");
    expect(priceColor(FLOOR_PX, LIMITS)).toBe("floor");
    expect(priceColor(REF_PX, LIMITS)).toBe("ref");
    expect(priceColor(UP_PX, LIMITS)).toBe("up");
    expect(priceColor(DOWN_PX, LIMITS)).toBe("down");
  });
});
