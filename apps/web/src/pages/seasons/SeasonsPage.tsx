import { SEASON_MARKETS, SEASON_STATUSES, type Season, type SeasonStatus } from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useMemo, useState, type ChangeEvent } from "react";
import { messageForError } from "../../auth/error-messages";
import { formatSeasonCash, SEASON_KIND_LABELS, seasonMarketLabel, type SeasonMarket } from "./season-display";
import {
  formatIsoDateVn,
  SEASON_STATUS_LABELS,
  useSeasons,
} from "./use-seasons";

type StatusFilter = "all" | SeasonStatus;
type MarketFilter = "all" | SeasonMarket;

const FILTER_OPTIONS: readonly { readonly value: StatusFilter; readonly label: string }[] = [
  { value: "all", label: "Tất cả" },
  ...SEASON_STATUSES.map((status) => ({ value: status, label: SEASON_STATUS_LABELS[status] })),
];

const STATUS_BADGE_CLASSES: Readonly<Record<SeasonStatus, string>> = {
  upcoming: "bg-blue-500/10 text-blue-700 dark:text-blue-300",
  running: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  finished: "bg-muted text-muted-foreground",
  cancelled: "bg-destructive/10 text-destructive",
};

function StatusFilterButton({
  value,
  label,
  selected,
  onSelect,
}: {
  readonly value: StatusFilter;
  readonly label: string;
  readonly selected: boolean;
  readonly onSelect: (next: StatusFilter) => void;
}) {
  const handleClick = useCallback(() => onSelect(value), [onSelect, value]);
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={handleClick}
      className={`rounded-md border px-3 py-1 text-xs font-medium ${
        selected ? "border-primary bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"
      }`}
    >
      {label}
    </button>
  );
}

function SeasonCard({ season }: { readonly season: Season }) {
  return (
    <article className="panel flex flex-col justify-between gap-3 p-4">
      <div className="space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-base font-semibold">
            <Link to="/seasons/$id" params={{ id: season.id }} className="hover:underline">
              {season.name}
            </Link>
          </h2>
          <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[season.status]}`}>
            {SEASON_STATUS_LABELS[season.status]}
          </span>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <div>
            <dt className="inline">Thời gian: </dt>
            <dd className="inline font-medium text-foreground">
              {formatIsoDateVn(season.startsOn)} – {formatIsoDateVn(season.endsOn)}
            </dd>
          </div>
          <div>
            <dt className="inline">Loại tài khoản: </dt>
            <dd className="inline font-medium text-foreground">{SEASON_KIND_LABELS[season.accountKind]}</dd>
          </div>
          <div>
            <dt className="inline">Sàn: </dt>
            <dd className="inline font-medium text-foreground">{seasonMarketLabel(season.market)}</dd>
          </div>
          <div>
            <dt className="inline">Vốn ban đầu: </dt>
            <dd className="figures inline font-medium text-foreground">{formatSeasonCash(season.initialCash, season.market)}</dd>
          </div>
        </dl>
      </div>
      <div className="text-right">
        <Link to="/seasons/$id" params={{ id: season.id }} className="text-xs font-medium text-primary hover:underline">
          Xem chi tiết →
        </Link>
      </div>
    </article>
  );
}

function MarketFilterSelect({
  value,
  onSelect,
}: {
  readonly value: MarketFilter;
  readonly onSelect: (next: MarketFilter) => void;
}) {
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => onSelect(event.target.value as MarketFilter),
    [onSelect],
  );
  return (
    <select
      aria-label="Lọc sàn"
      value={value}
      onChange={handleChange}
      className="rounded-md border bg-background px-2.5 py-1 text-xs"
    >
      <option value="all">Tất cả sàn</option>
      {SEASON_MARKETS.map((market) => (
        <option key={market} value={market}>
          {seasonMarketLabel(market)}
        </option>
      ))}
    </select>
  );
}

function SeasonFilters({
  status,
  market,
  onStatusChange,
  onMarketChange,
}: {
  readonly status: StatusFilter;
  readonly market: MarketFilter;
  readonly onStatusChange: (next: StatusFilter) => void;
  readonly onMarketChange: (next: MarketFilter) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <MarketFilterSelect value={market} onSelect={onMarketChange} />
      <div role="group" aria-label="Lọc trạng thái mùa giải" className="flex flex-wrap gap-1.5">
        {FILTER_OPTIONS.map((option) => (
          <StatusFilterButton
            key={option.value}
            value={option.value}
            label={option.label}
            selected={status === option.value}
            onSelect={onStatusChange}
          />
        ))}
      </div>
    </div>
  );
}

export function SeasonsPage() {
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [market, setMarket] = useState<MarketFilter>("all");
  const seasonsQuery = useSeasons();

  const visibleSeasons = useMemo(() => {
    const items = seasonsQuery.data ?? [];
    return items.filter(
      (season) =>
        (filter === "all" || season.status === filter) && (market === "all" || season.market === market),
    );
  }, [seasonsQuery.data, filter, market]);

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Mùa giải thi đấu</h1>
          <p className="text-xs text-muted-foreground">
            Đăng ký tham gia mùa giải giao dịch giấy và theo dõi bảng xếp hạng.
          </p>
        </div>
        <SeasonFilters status={filter} market={market} onStatusChange={setFilter} onMarketChange={setMarket} />
      </div>

      {seasonsQuery.isLoading && <p className="text-sm text-muted-foreground">Đang tải danh sách mùa giải…</p>}

      {seasonsQuery.isError && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {messageForError(seasonsQuery.error)}
        </p>
      )}

      {!seasonsQuery.isLoading && !seasonsQuery.isError && visibleSeasons.length === 0 && (
        <div className="panel p-6 text-center text-sm text-muted-foreground">
          Chưa có mùa giải nào phù hợp.
        </div>
      )}

      {visibleSeasons.length > 0 && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {visibleSeasons.map((season) => (
            <SeasonCard key={season.id} season={season} />
          ))}
        </div>
      )}
    </main>
  );
}
