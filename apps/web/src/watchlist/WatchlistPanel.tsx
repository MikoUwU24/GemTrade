import { MAX_WATCHLISTS, type Watchlist, type WatchlistItem } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCreateWatchlist, useIsSavingWatchlist, useSaveWatchlist } from "./use-watchlists";

const LIST_LIMIT_HINT = `Tối đa ${MAX_WATCHLISTS} danh sách`;

interface WatchlistRowProperties {
  readonly watchlist: Watchlist;
  readonly item: WatchlistItem;
}

function WatchlistRow({ watchlist, item }: WatchlistRowProperties) {
  const { mutate: saveList } = useSaveWatchlist();
  const isSaving = useIsSavingWatchlist();
  const handleRemove = useCallback(
    () =>
      saveList({
        watchlist,
        symbols: watchlist.items.filter((other) => other.symbol !== item.symbol).map((other) => other.symbol),
      }),
    [saveList, watchlist, item.symbol],
  );

  return (
    <li className="flex items-center justify-between gap-2 text-sm">
      <Link to="/symbol/$symbol" params={{ symbol: item.symbol }} className="font-medium hover:underline">
        {item.symbol}
      </Link>
      {!item.tradable && <span className="text-xs text-muted-foreground">Không còn giao dịch</span>}
      <Button variant="ghost" size="icon-xs" aria-label={`Xóa ${item.symbol}`} disabled={isSaving} onClick={handleRemove}>
        <X />
      </Button>
    </li>
  );
}

function WatchlistItems({ watchlist }: { readonly watchlist: Watchlist }) {
  if (watchlist.items.length === 0) return <p className="text-sm text-muted-foreground">Danh sách trống.</p>;
  const items = [...watchlist.items].sort((first, second) => first.position - second.position);
  return (
    <ul className="flex flex-col gap-1">
      {items.map((item) => (
        <WatchlistRow key={item.symbol} watchlist={watchlist} item={item} />
      ))}
    </ul>
  );
}

interface NewWatchlistFormProperties {
  readonly isAtLimit: boolean;
  readonly onCreated: (id: string) => void;
}

function NewWatchlistForm({ isAtLimit, onCreated }: NewWatchlistFormProperties) {
  const [name, setName] = useState("");
  const { mutateAsync: createList, isPending } = useCreateWatchlist();
  const trimmedName = name.trim();

  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => setName(event.target.value), []);
  const handleSubmit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      try {
        const created = await createList({ name: trimmedName, symbols: [] });
        setName("");
        onCreated(created.id);
      } catch {
        // useCreateWatchlist already toasts the failure; keep the typed name for a retry.
      }
    },
    [createList, trimmedName, onCreated],
  );

  return (
    <form className="flex flex-col gap-1" onSubmit={handleSubmit}>
      <div className="flex gap-2">
        <Input aria-label="Tên danh sách mới" value={name} onChange={handleChange} />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          title={isAtLimit ? LIST_LIMIT_HINT : undefined}
          disabled={isAtLimit || trimmedName === "" || isPending}
        >
          Tạo danh sách
        </Button>
      </div>
      {isAtLimit && <p className="text-xs text-muted-foreground">{LIST_LIMIT_HINT}</p>}
    </form>
  );
}

interface WatchlistPanelProperties {
  readonly watchlists: readonly Watchlist[];
  readonly active: Watchlist | undefined;
  readonly onSelect: (id: string) => void;
}

export function WatchlistPanel({ watchlists, active, onSelect }: WatchlistPanelProperties) {
  const handleSelect = useCallback((event: ChangeEvent<HTMLSelectElement>) => onSelect(event.target.value), [onSelect]);
  return (
    <section aria-label="Danh sách theo dõi" className="flex flex-col gap-3">
      {active && (
        <>
          <select
            aria-label="Chọn danh sách"
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={active.id}
            onChange={handleSelect}
          >
            {watchlists.map((list) => (
              <option key={list.id} value={list.id}>
                {list.name}
              </option>
            ))}
          </select>
          <WatchlistItems watchlist={active} />
        </>
      )}
      <NewWatchlistForm isAtLimit={watchlists.length >= MAX_WATCHLISTS} onCreated={onSelect} />
    </section>
  );
}
