import { describe, expect, it } from "vitest";

import { peerMedian } from "./peer-median.js";

/** "1 2 - 4": numbers as an analyst writes them, "-" for a peer without a value. */
function values(list: string): (number | null)[] {
  return list.split(" ").map((item) => (item === "-" ? null : Number(item)));
}

describe("peerMedian (BR-131, RF9)", () => {
  it("is null with only 4 valued peers", () => {
    expect(peerMedian(values("1 2 3 4 -"))).toBeNull();
  });

  it("is the middle value with 5 valued peers in any order", () => {
    expect(peerMedian(values("5 1 3 2 4"))).toBe(Number("3"));
  });

  it("averages the two middle values for an even count", () => {
    expect(peerMedian(values("1 2 3 4 5 6"))).toBe(Number("3.5"));
  });
});
