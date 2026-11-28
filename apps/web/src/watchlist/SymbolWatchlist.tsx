import { useState } from "react";
import { messageForError } from "../auth/error-messages";
import { useMe } from "../auth/use-me";
import { AddToWatchlistButton } from "./AddToWatchlistButton";
import { useWatchlists } from "./use-watchlists";
import { WatchlistPanel } from "./WatchlistPanel";

function VerifiedWatchlist({ symbol, userId }: { readonly symbol: string; readonly userId: string }) {
  const { data, error, isSuccess } = useWatchlists(userId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const watchlists = data ?? [];
  const active = watchlists.find((list) => list.id === selectedId) ?? watchlists[0];

  return (
    <aside className="flex w-64 shrink-0 flex-col gap-3">
      <AddToWatchlistButton symbol={symbol} target={active} isLoaded={isSuccess} />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {messageForError(error)}
        </p>
      )}
      <WatchlistPanel watchlists={watchlists} active={active} onSelect={setSelectedId} />
    </aside>
  );
}

/** Watchlist column of the symbol page; guests and unverified users see nothing (the verify banner explains). */
export function SymbolWatchlist({ symbol }: { readonly symbol: string }) {
  const { me } = useMe();
  if (!me?.emailVerified) return null;
  return <VerifiedWatchlist symbol={symbol} userId={me.id} />;
}
