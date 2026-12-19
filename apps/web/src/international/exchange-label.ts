import { splitMarketSymbol } from "@gemtrade/contracts";

/** Exchange codes whose stored value is not the name users know (instruments.exchange `EPA`). */
const EXCHANGE_DISPLAY_NAME: Readonly<Record<string, string>> = { EPA: "Euronext Paris" };

/** Returns the ticker root without market suffix (e.g., `AAPL.US` -> `AAPL`, `BRK.B.US` -> `BRK.B`). */
export function displaySymbolRoot(symbol: string): string {
  return splitMarketSymbol(symbol).root;
}

/** Exchange name users know (`EPA` reads `Euronext Paris`). */
export function exchangeDisplayName(exchange: string): string {
  return EXCHANGE_DISPLAY_NAME[exchange] ?? exchange;
}

/** Formats a symbol and exchange for display (e.g., `AAPL · NASDAQ`, `MC · Euronext Paris`). */
export function formatSymbolExchange(symbol: string, exchange: string): string {
  return `${displaySymbolRoot(symbol)} · ${exchangeDisplayName(exchange)}`;
}
