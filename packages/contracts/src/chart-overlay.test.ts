import { describe, expect, it } from "vitest";

import { conditionalReplaceBodySchema, orderReplaceBodySchema } from "./chart-overlay.js";

describe("orderReplaceBodySchema", () => {
  it("rejects zero prices and reserved conditional client ids", () => {
    expect(orderReplaceBodySchema.safeParse({ limitPrice: 0, clientOrderId: "manual-1" }).success).toBe(false);
    expect(orderReplaceBodySchema.safeParse({ limitPrice: 44_500, clientOrderId: "cond-123" }).success).toBe(false);
    expect(orderReplaceBodySchema.safeParse({ limitPrice: 44_500, clientOrderId: "manual-1" }).success).toBe(true);
  });
});

describe("conditionalReplaceBodySchema", () => {
  it("requires positive trigger and optional limit prices", () => {
    expect(conditionalReplaceBodySchema.safeParse({ triggerPrice: 0 }).success).toBe(false);
    expect(conditionalReplaceBodySchema.safeParse({ triggerPrice: 44_500, limitPrice: 0 }).success).toBe(false);
    expect(conditionalReplaceBodySchema.safeParse({ triggerPrice: 44_500 }).success).toBe(true);
  });
});
