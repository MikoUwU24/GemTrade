import {
  newsAliasesResponseSchema,
  newsAliasSchema,
  newsSourceSchema,
  newsSourcesResponseSchema,
  type NewsAlias,
  type NewsSource,
} from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../../../api/context";

const SOURCES_KEY = ["admin", "news", "sources"] as const;
const ALIASES_KEY = ["admin", "news", "aliases"] as const;

export function useNewsSources() {
  const api = useApi();
  return useQuery({
    queryKey: SOURCES_KEY,
    queryFn: async () => newsSourcesResponseSchema.parse(await api.send("GET", "/admin/news/sources")).sources,
  });
}

export function useToggleNewsSource() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<NewsSource, Error, { readonly id: string; readonly enabled: boolean }>({
    mutationFn: async ({ id, enabled }) =>
      newsSourceSchema.parse(await api.send("PATCH", `/admin/news/sources/${encodeURIComponent(id)}`, { body: { enabled } })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SOURCES_KEY }),
  });
}

export function useRemoveNewsTag() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<void, Error, { readonly newsId: string; readonly symbol: string }>({
    mutationFn: async ({ newsId, symbol }) => {
      await api.send("DELETE", `/admin/news/${newsId}/symbols/${encodeURIComponent(symbol)}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["news"] }),
  });
}

/** Aliases of one symbol; idle while `symbol` is empty. */
export function useNewsAliases(symbol: string) {
  const api = useApi();
  return useQuery({
    queryKey: [...ALIASES_KEY, symbol],
    enabled: symbol !== "",
    queryFn: async () =>
      newsAliasesResponseSchema.parse(await api.send("GET", `/admin/news/aliases?symbol=${encodeURIComponent(symbol)}`)).aliases,
  });
}

export function useToggleNewsAlias() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation<NewsAlias, Error, NewsAlias>({
    mutationFn: async ({ symbol, alias, enabled }) =>
      newsAliasSchema.parse(
        await api.send("PATCH", `/admin/news/aliases/${encodeURIComponent(symbol)}/${encodeURIComponent(alias)}`, { body: { enabled } }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ALIASES_KEY }),
  });
}
