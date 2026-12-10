import { newsSourceSchema, newsSourcesResponseSchema, type NewsSource } from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../../../api/context";

const SOURCES_KEY = ["admin", "news", "sources"] as const;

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
