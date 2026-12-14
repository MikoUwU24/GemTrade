import { splitMarketSymbol } from "@gemtrade/contracts";

/** Returns the ticker root without market suffix (e.g., `AAPL.US` -> `AAPL`, `BRK.B.US` -> `BRK.B`). */
export function displaySymbolRoot(symbol: string): string {
  return splitMarketSymbol(symbol).root;
}

/** Formats a symbol and exchange for display (e.g., `AAPL · NASDAQ`). */
export function formatSymbolExchange(symbol: string, exchange: string): string {
  return `${displaySymbolRoot(symbol)} · ${exchange}`;
}
