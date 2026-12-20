import { describe, expect, it } from "vitest";
import { isTradableInSeason } from "./season-display";

describe("isTradableInSeason (BR-199)", () => {
  it.each([
    ["VOD.L", true],
    ["CPG.L", false],
    ["MTLN.L", false],
    ["SAP.DE", false],
    ["FPT", false],
  ])("%s in an LSE season: %s", (symbol, tradable) => {
    expect(isTradableInSeason(symbol, "lse")).toBe(tradable);
  });
});
