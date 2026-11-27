import { instrumentDetailSchema, type InstrumentDetail } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../../api/context";

const SEARCH_LIMIT = 10;

/** Looks up exchange, name, and optional CW/Futures details for the symbol page. */
export function useInstrument(symbol: string): InstrumentDetail | undefined {
  const api = useApi();
  const detailQuery = useQuery({
    queryKey: ["instrument-detail", symbol],
    queryFn: async () => {
      const response = await api.send("GET", `/instruments/${encodeURIComponent(symbol)}`);
      const parsed = instrumentDetailSchema.safeParse(response);
      return parsed.success ? parsed.data : null;
    },
  });

  const searchQuery = useQuery({
    queryKey: ["instrument", symbol],
    queryFn: () => api.searchInstruments({ q: symbol, limit: SEARCH_LIMIT }),
    enabled: !detailQuery.data,
  });

  if (detailQuery.data) return detailQuery.data;
  return searchQuery.data?.instruments.find((instrument) => instrument.symbol === symbol);
}
