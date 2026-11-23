import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { INDICATOR_CATALOG, INDICATOR_IDS, indicatorParamsSchema } from "./indicators.js";

const findSpec = (id: string) => INDICATOR_CATALOG.find((spec) => spec.id === id);

describe("indicatorParamsSchema", () => {
  it("parses default sma", () => {
    expect(indicatorParamsSchema.parse({ id: "sma", n: 20 })).toEqual({ id: "sma", n: 20 });
  });

  it("rejects sma n below range", () => {
    expect(() => indicatorParamsSchema.parse({ id: "sma", n: 1 })).toThrow(ZodError);
  });

  it("rejects macd fast >= slow", () => {
    expect(() =>
      indicatorParamsSchema.parse({ id: "macd", fast: 26, slow: 12, signal: 9 }),
    ).toThrow(ZodError);
  });

  it("rejects non-integer period", () => {
    expect(() => indicatorParamsSchema.parse({ id: "rsi", n: 14.5 })).toThrow(ZodError);
  });
});

describe("INDICATOR_CATALOG", () => {
  it("catalog covers every id with business-spec defaults", () => {
    expect(INDICATOR_CATALOG.map((spec) => spec.id)).toEqual([...INDICATOR_IDS]);
    expect(findSpec("sma")?.defaults).toEqual([
      { id: "sma", n: 20 },
      { id: "sma", n: 50 },
      { id: "sma", n: 200 },
    ]);
    expect(findSpec("bollinger")?.defaults).toEqual([{ id: "bollinger", n: 20, k: 2 }]);
    expect(findSpec("stochastic")?.defaults).toEqual([
      { id: "stochastic", k: 14, smooth: 3, d: 3 },
    ]);
  });

  it("every default passes its own schema", () => {
    const allDefaults = INDICATOR_CATALOG.flatMap((spec) => spec.defaults);
    for (const params of allDefaults) {
      expect(indicatorParamsSchema.parse(params)).toEqual(params);
    }
  });
});
