import { describe, expect, it } from "vitest";

import { quoteChannelFor } from "./use-quote";

describe("quoteChannelFor (N-I4)", () => {
  it("routes the indices P2c publishes to idx:", () => {
    expect(quoteChannelFor("VNINDEX")).toBe("idx:VNINDEX");
    expect(quoteChannelFor("VN30")).toBe("idx:VN30");
    expect(quoteChannelFor("HNXINDEX")).toBe("idx:HNXINDEX");
    expect(quoteChannelFor("UPCOMINDEX")).toBe("idx:UPCOMINDEX");
  });

  it("routes stocks, CW and futures to q:", () => {
    expect(quoteChannelFor("FPT")).toBe("q:FPT");
    expect(quoteChannelFor("HNX")).toBe("q:HNX");
  });
});
