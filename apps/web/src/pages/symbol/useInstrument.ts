import type { Instrument } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../../api/context";

const SEARCH_LIMIT = 10;

/** Looks up exchange and name for the header; the bars endpoint does not carry them. */
export function useInstrument(symbol: string): Instrument | undefined {
  const api = useApi();
  const { data } = useQuery({
    queryKey: ["instrument", symbol],
    queryFn: () => api.searchInstruments({ q: symbol, limit: SEARCH_LIMIT }),
  });
  return data?.instruments.find((instrument) => instrument.symbol === symbol);
}
