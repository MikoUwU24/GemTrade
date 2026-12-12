import {
  dividendsResponseSchema,
  peersResponseSchema,
  shareholdersResponseSchema,
  statementsResponseSchema,
} from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import type { ZodType } from "zod";
import { useApi } from "../api/context";

// Statements and peers change at most daily (nightly sync); the API caches them for an hour.
const STALE_MS = 3_600_000;

function useFundamentals<T>(path: string, schema: ZodType<T>) {
  const api = useApi();
  return useQuery({
    queryKey: ["fundamentals", path],
    queryFn: async () => schema.parse(await api.send("GET", path)),
    staleTime: STALE_MS,
  });
}

const base = (symbol: string): string => `/fundamentals/${encodeURIComponent(symbol)}`;

export const useStatements = (symbol: string, period: "year" | "quarter") =>
  useFundamentals(`${base(symbol)}/statements?period=${period}`, statementsResponseSchema);
export const usePeers = (symbol: string) => useFundamentals(`${base(symbol)}/peers`, peersResponseSchema);
export const useShareholders = (symbol: string) => useFundamentals(`${base(symbol)}/shareholders`, shareholdersResponseSchema);
export const useDividends = (symbol: string) => useFundamentals(`${base(symbol)}/dividends`, dividendsResponseSchema);
