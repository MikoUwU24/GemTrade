import { describe, expect, it } from "vitest";

import { parseBarEntry } from "./bar-stream.js";

describe("parseBarEntry", () => {
  it("parses valid closed 1m bar", () => {
    const startMs = 1_795_395_600_000;
    const entry = parseBarEntry("1-0", [
      "v",
      "1",
      "sym",
      "FPT",
      "b",
      `[${String(startMs)},44900,45000,44800,44950,12000]`,
      "closed",
      "true",
    ]);
    expect(entry).toEqual({
      id: "1-0",
      symbol: "FPT",
      bar: { startMs, open: 44_900, high: 45_000, low: 44_800, close: 44_950, volume: 12_000 },
    });
  });

  it("returns bar: null for malformed payload or unclosed bar", () => {
    expect(parseBarEntry("1-1", ["v", "1", "sym", "FPT", "b", "not-json", "closed", "true"]).bar).toBeNull();
    expect(parseBarEntry("1-2", ["v", "1", "sym", "FPT", "b", "[1,2,3,4,5,6]", "closed", "false"]).bar).toBeNull();
  });

  it("returns bar: null for a pending entry the stream already trimmed (review m1)", () => {
    expect(parseBarEntry("1-3", null)).toEqual({ id: "1-3", symbol: "", bar: null });
  });
});
