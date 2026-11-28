import { describe, expect, it } from "vitest";

import { orderRequestFingerprint } from "./index.js";

describe("orderRequestFingerprint", () => {
  it("formats LO and MKT drafts deterministically", () => {
    const lo = orderRequestFingerprint({
      symbol: "FPT",
      side: "buy",
      type: "LO",
      quantity: 100,
      limitPrice: 44500,
    });
    expect(lo).toBe("FPT|buy|LO|100|44500");

    const mkt = orderRequestFingerprint({
      symbol: "FPT",
      side: "buy",
      type: "MKT",
      quantity: 100,
      limitPrice: null,
    });
    expect(mkt).toBe("FPT|buy|MKT|100|-");

    const differentQty = orderRequestFingerprint({
      symbol: "FPT",
      side: "buy",
      type: "LO",
      quantity: 200,
      limitPrice: 44500,
    });
    expect(differentQty).not.toBe(lo);
  });
});
