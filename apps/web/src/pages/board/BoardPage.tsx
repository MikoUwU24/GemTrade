import { useCallback } from "react";

import { useMe } from "../../auth/use-me";
import { useSession } from "../../realtime/use-session";
import { useWatchlists } from "../../watchlist/use-watchlists";
import { boardFilterOptions, type BoardFilterOption } from "./board-filters";
import { BoardTable } from "./BoardTable";
import { SessionBadge } from "./SessionBadge";
import { useBoardRows } from "./use-board-rows";

export interface BoardPageProperties {
  readonly group: string;
  readonly onGroupChange: (group: string) => void;
}

interface FilterTabProperties {
  readonly option: BoardFilterOption;
  readonly active: boolean;
  readonly onSelect: (group: string) => void;
}

function FilterTab({ option, active, onSelect }: FilterTabProperties) {
  const handleClick = useCallback(() => onSelect(option.value), [onSelect, option.value]);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={handleClick}
      className={`rounded border px-3 py-1 text-xs font-medium ${
        active ? "bg-foreground text-background" : "bg-background hover:bg-muted"
      }`}
    >
      {option.label}
    </button>
  );
}

function LiveSessionBadge() {
  const session = useSession();
  return <SessionBadge phase={session.phase} delayMs={session.delayMs} />;
}

export function BoardPage({ group, onGroupChange }: BoardPageProperties) {
  const { me } = useMe();
  const isVerified = Boolean(me?.emailVerified);
  const watchlistsQuery = useWatchlists({
    userId: isVerified ? me?.id : undefined,
    enabled: isVerified,
  });
  const watchlists = isVerified ? (watchlistsQuery.data ?? []) : [];
  const options = boardFilterOptions(watchlists);
  const { symbols, priceScaleOf, isLoading, error } = useBoardRows(group);

  return (
    <main className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Bộ lọc bảng giá" className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <FilterTab
              key={option.value}
              option={option}
              active={option.value === group}
              onSelect={onGroupChange}
            />
          ))}
        </div>
        <LiveSessionBadge />
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          Không tải được bảng giá, vui lòng thử lại sau.
        </p>
      )}
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Đang tải bảng giá…</p>
      ) : (
        <BoardTable symbols={symbols} priceScaleOf={priceScaleOf} />
      )}
    </main>
  );
}
