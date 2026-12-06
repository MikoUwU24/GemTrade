import type { Quote } from "@gemtrade/contracts";
import { useEffect, useState } from "react";
import { useRealtime } from "../realtime/RealtimeProvider";

const SNAPSHOT_INTERVAL_MS = 1000;
const NO_QUOTES: readonly Quote[] = [];

function sameQuotes(previous: readonly Quote[], next: readonly Quote[]): boolean {
  return previous.length === next.length && previous.every((quote, index) => quote === next[index]);
}

/**
 * Quotes of many symbols sampled once a second. Aggregates (breadth, heatmap, movers) would otherwise
 * re-render on every tick of every symbol.
 */
export function useQuotesSnapshot(symbols: readonly string[]): readonly Quote[] {
  const { store } = useRealtime();
  const [quotes, setQuotes] = useState(NO_QUOTES);

  useEffect(() => {
    const sample = () => {
      const next = symbols.map((symbol) => store.getQuote(symbol)).filter((quote) => quote !== undefined);
      setQuotes((previous) => (sameQuotes(previous, next) ? previous : next));
    };
    sample();
    const timer = setInterval(sample, SNAPSHOT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [store, symbols]);

  return quotes;
}
