import { watchlistSchema, type Watchlist, type WatchlistWrite } from "@gemtrade/contracts";
import { useMemo } from "react";
import { z } from "zod";
import type { ApiClient } from "../api/client";
import { useApi } from "../api/context";

const watchlistsResponseSchema = z.object({ watchlists: z.array(watchlistSchema) });

export interface SaveWatchlistInput {
  readonly watchlist: Watchlist;
  readonly symbols: readonly string[];
}

export interface WatchlistApi {
  list(): Promise<Watchlist[]>;
  create(body: WatchlistWrite): Promise<Watchlist>;
  /** Optimistic write: the server rejects with 412 when `watchlist.version` is stale. */
  save(input: SaveWatchlistInput): Promise<Watchlist>;
}

export function createWatchlistApi(client: ApiClient): WatchlistApi {
  return {
    list: async () => watchlistsResponseSchema.parse(await client.send("GET", "/watchlists")).watchlists,
    create: async (body) => watchlistSchema.parse(await client.send("POST", "/watchlists", { body })),
    save: async ({ watchlist, symbols }) =>
      watchlistSchema.parse(
        await client.send("PUT", `/watchlists/${encodeURIComponent(watchlist.id)}`, {
          body: { name: watchlist.name, symbols },
          headers: { "If-Match": `"${watchlist.version}"` },
        }),
      ),
  };
}

export function useWatchlistApi(): WatchlistApi {
  const client = useApi();
  return useMemo(() => createWatchlistApi(client), [client]);
}
