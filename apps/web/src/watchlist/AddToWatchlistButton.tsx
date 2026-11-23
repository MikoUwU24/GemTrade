import { MAX_WATCHLIST_SYMBOLS, type Watchlist } from "@gemtrade/contracts";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { useCreateWatchlist, useIsSavingWatchlist, useSaveWatchlist } from "./use-watchlists";

export const FIRST_WATCHLIST_NAME = "Danh sách 1";
const FULL_HINT = `Tối đa ${MAX_WATCHLIST_SYMBOLS} mã`;
const ALREADY_ADDED_HINT = "Mã đã có trong danh sách";

interface AddToWatchlistButtonProperties {
  readonly symbol: string;
  /** The list to add to; undefined means the user has none yet and one is created on click. */
  readonly target: Watchlist | undefined;
  readonly isLoaded: boolean;
}

function disabledHint(target: Watchlist | undefined, symbol: string): string | undefined {
  if (!target) return undefined;
  if (target.items.some((item) => item.symbol === symbol)) return ALREADY_ADDED_HINT;
  if (target.items.length >= MAX_WATCHLIST_SYMBOLS) return FULL_HINT;
  return undefined;
}

export function AddToWatchlistButton({ symbol, target, isLoaded }: AddToWatchlistButtonProperties) {
  const save = useSaveWatchlist();
  const create = useCreateWatchlist();
  const hint = disabledHint(target, symbol);
  const isBusy = useIsSavingWatchlist() || create.isPending;

  const { mutate: saveList } = save;
  const { mutate: createList } = create;
  const handleClick = useCallback(() => {
    if (!target) {
      createList({ name: FIRST_WATCHLIST_NAME, symbols: [symbol] });
      return;
    }
    saveList({ watchlist: target, symbols: [...target.items.map((item) => item.symbol), symbol] });
  }, [target, symbol, saveList, createList]);

  return (
    <Button
      variant="outline"
      size="sm"
      title={hint}
      disabled={!isLoaded || isBusy || hint !== undefined}
      onClick={handleClick}
    >
      + Watchlist
    </Button>
  );
}
