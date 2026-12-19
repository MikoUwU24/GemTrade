import { describe, expect, it } from "vitest";
import { displaySymbolRoot, formatSymbolExchange } from "./exchange-label";

describe("exchange-label", () => {
  it.each([
    { symbol: "AAPL.US", expected: "AAPL" },
    { symbol: "BRK.B.US", expected: "BRK.B" },
    { symbol: "FPT", expected: "FPT" },
  ])("displaySymbolRoot($symbol) -> $expected", ({ symbol, expected }) => {
    expect(displaySymbolRoot(symbol)).toBe(expected);
  });

  it.each([
    { symbol: "AAPL.US", exchange: "NASDAQ", expected: "AAPL · NASDAQ" },
    { symbol: "BRK.B.US", exchange: "NYSE", expected: "BRK.B · NYSE" },
    { symbol: "FPT", exchange: "HOSE", expected: "FPT · HOSE" },
    { symbol: "MC.PA", exchange: "EPA", expected: "MC · Euronext Paris" },
    { symbol: "7203.T", exchange: "TSE", expected: "7203 · TSE" },
  ])("formatSymbolExchange($symbol, $exchange) -> $expected", ({ symbol, exchange, expected }) => {
    expect(formatSymbolExchange(symbol, exchange)).toBe(expected);
  });
});
