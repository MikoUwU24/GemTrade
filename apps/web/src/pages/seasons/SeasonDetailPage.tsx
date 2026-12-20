import {
  TOP_PUBLIC_RANKS,
  type Me,
  type MeSeasonSummary,
  type Season,
  type SeasonStandingsResponse,
  type StandingRow,
} from "@gemtrade/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { messageForError } from "../../auth/error-messages";
import { useMe } from "../../auth/use-me";
import { createScaledPriceFormatter, formatNumber } from "../../lib/format-number";
import {
  formatSeasonCash,
  SEASON_KIND_LABELS,
  seasonMarketLabel,
  seasonScopeNote,
  standingsUpdateNote,
  type SeasonMarket,
} from "./season-display";
import {
  formatIsoDateVn,
  formatPercentVn,
  formatSignedPercentVn,
  SEASON_STATUS_LABELS,
  useJoinSeason,
  useMySeasons,
  useSeason,
  useSeasonStandings,
  useTopStandingOrders,
  type PublicSeasonOrder,
} from "./use-seasons";

const ORDER_TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const SIDE_LABELS: Readonly<Record<string, string>> = {
  buy: "Mua",
  sell: "Bán",
};

const ORDER_STATUS_LABELS: Readonly<Record<string, string>> = {
  open: "Đang mở",
  partially_filled: "Khớp một phần",
  filled: "Đã khớp",
  cancelled: "Đã hủy",
  expired: "Hết hạn",
};

function formatOrderTimeVn(iso: string): string {
  return ORDER_TIME_FORMAT.format(new Date(iso)).replace(",", "");
}

function SeasonRulesBox({ rules }: { readonly rules: Readonly<Record<string, unknown>> }) {
  const entries = Object.entries(rules);
  if (entries.length === 0) return null;
  return (
    <div className="border-t pt-3">
      <h2 className="mb-1.5 text-xs font-semibold text-muted-foreground">Thể lệ</h2>
      <dl className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
        {entries.map(([key, value]) => (
          <div key={key}>
            <dt className="inline text-muted-foreground">{key}: </dt>
            <dd className="inline font-medium">{typeof value === "string" ? value : JSON.stringify(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function JoinedBadge({ myEntry }: { readonly myEntry: MeSeasonSummary | undefined }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <span className="rounded-md bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
        Đã tham gia
      </span>
      {myEntry?.status === "disqualified" && (
        <span className="text-xs text-destructive">
          Đã bị loại{myEntry.disqualifiedReason ? `: ${myEntry.disqualifiedReason}` : ""}
        </span>
      )}
    </div>
  );
}

interface SeasonJoinActionProperties {
  readonly season: Season;
  readonly me: Me | null;
  readonly myEntry: MeSeasonSummary | undefined;
  readonly joined: boolean;
  readonly joining: boolean;
  readonly joinError: unknown;
  readonly onJoin: () => void;
}

function SeasonJoinAction({
  season,
  me,
  myEntry,
  joined,
  joining,
  joinError,
  onJoin,
}: SeasonJoinActionProperties) {
  if (myEntry !== undefined || joined) return <JoinedBadge myEntry={myEntry} />;
  if (season.status !== "upcoming") return null;

  if (me === null) {
    return (
      <Link
        to="/login"
        search={{ next: `/seasons/${season.id}` }}
        className="rounded-md border px-3 py-1.5 text-xs font-medium text-primary hover:bg-muted"
      >
        Đăng nhập để đăng ký
      </Link>
    );
  }
  if (!me.emailVerified) {
    return <p className="text-xs text-muted-foreground">Hãy xác thực email để đăng ký mùa giải.</p>;
  }
  return (
    <div className="flex flex-col items-end gap-1.5">
      <Button type="button" size="sm" disabled={joining} onClick={onJoin}>
        {joining ? "Đang đăng ký…" : "Đăng ký"}
      </Button>
      {joinError !== null && (
        <p role="alert" className="text-xs text-destructive">
          {messageForError(joinError)}
        </p>
      )}
    </div>
  );
}

function EligibilityCell({ eligible }: { readonly eligible: boolean }) {
  if (eligible) {
    return <span className="text-xs text-emerald-700 dark:text-emerald-300">Đủ điều kiện</span>;
  }
  return (
    <div className="flex flex-col">
      <span className="text-xs font-medium text-muted-foreground">Chưa đủ điều kiện</span>
      <span className="text-[11px] text-muted-foreground">
        Cần ít nhất 5 lệnh khớp và 3 mã khác nhau
      </span>
    </div>
  );
}

function StandingRowItem({
  row,
  isFinished,
  selectedRank,
  onSelectRank,
}: {
  readonly row: StandingRow;
  readonly isFinished: boolean;
  readonly selectedRank: number | null;
  readonly onSelectRank: (rank: number) => void;
}) {
  const isEligible = row.eligible && row.rank !== null;
  const canViewOrders = isFinished && row.rank !== null && row.rank <= TOP_PUBLIC_RANKS;
  const handleViewOrders = useCallback(() => {
    if (row.rank !== null) onSelectRank(row.rank);
  }, [onSelectRank, row.rank]);

  return (
    <tr className="border-b last:border-b-0">
      <td className="figures px-3 py-2 font-medium">{row.rank ?? "—"}</td>
      <td className="px-3 py-2 font-medium">{row.nickname}</td>
      <td className={`figures px-3 py-2 text-right ${row.twr > 0 ? "text-up" : row.twr < 0 ? "text-down" : ""}`}>
        {formatSignedPercentVn(row.twr)}
      </td>
      <td className="figures px-3 py-2 text-right">{formatPercentVn(row.maxDrawdown)}</td>
      <td className="figures px-3 py-2 text-right">{formatNumber(row.fillCount)}</td>
      <td className="px-3 py-2">
        <EligibilityCell eligible={isEligible} />
      </td>
      {isFinished && (
        <td className="px-3 py-2 text-right">
          {canViewOrders && (
            <Button
              type="button"
              variant={selectedRank === row.rank ? "default" : "outline"}
              size="sm"
              aria-label={`Xem lệnh hạng ${row.rank}`}
              onClick={handleViewOrders}
              className="h-7 px-2.5 text-xs"
            >
              Xem lệnh
            </Button>
          )}
        </td>
      )}
    </tr>
  );
}

function StandingsTableHeader({ isFinished }: { readonly isFinished: boolean }) {
  return (
    <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
      <tr>
        <th scope="col" className="px-3 py-2 text-left font-medium">Hạng</th>
        <th scope="col" className="px-3 py-2 text-left font-medium">Biệt danh</th>
        <th scope="col" className="px-3 py-2 text-right font-medium">TWR</th>
        <th scope="col" className="px-3 py-2 text-right font-medium">Max Drawdown</th>
        <th scope="col" className="px-3 py-2 text-right font-medium">Lệnh khớp</th>
        <th scope="col" className="px-3 py-2 text-left font-medium">Điều kiện</th>
        {isFinished && <th scope="col" className="px-3 py-2 text-right font-medium">Top 10</th>}
      </tr>
    </thead>
  );
}

function StandingsTable({
  data,
  isFinished,
  selectedRank,
  onSelectRank,
}: {
  readonly data: SeasonStandingsResponse;
  readonly isFinished: boolean;
  readonly selectedRank: number | null;
  readonly onSelectRank: (rank: number) => void;
}) {
  if (data.standings.length === 0) {
    return (
      <div className="panel p-6 text-center text-sm text-muted-foreground">
        Chưa có dữ liệu bảng xếp hạng cho mùa giải này.
      </div>
    );
  }

  return (
    <div className="panel overflow-x-auto">
      {data.asOf && (
        <div className="border-b px-3 py-2 text-xs text-muted-foreground">
          Cập nhật đến ngày {formatIsoDateVn(data.asOf)}
        </div>
      )}
      <table className="w-full text-sm">
        <StandingsTableHeader isFinished={isFinished} />
        <tbody>
          {data.standings.map((row) => (
            <StandingRowItem
              key={`${row.rank ?? "unranked"}-${row.nickname}`}
              row={row}
              isFinished={isFinished}
              selectedRank={selectedRank}
              onSelectRank={onSelectRank}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatOrderLimitPrice(limitPrice: number | null, priceScale: number): string {
  if (limitPrice === null) return "—";
  if (priceScale === 0) return formatNumber(limitPrice);
  return createScaledPriceFormatter(priceScale)(limitPrice);
}

function TopOrdersTable({
  orders,
}: {
  readonly orders: readonly PublicSeasonOrder[];
}) {
  if (orders.length === 0) {
    return <p className="text-xs text-muted-foreground">Không có lệnh giao dịch nào.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="border-b bg-muted/40 text-muted-foreground">
          <tr>
            <th scope="col" className="px-2 py-1.5 text-left font-medium">Thời gian</th>
            <th scope="col" className="px-2 py-1.5 text-left font-medium">Mã CK</th>
            <th scope="col" className="px-2 py-1.5 text-left font-medium">Chiều</th>
            <th scope="col" className="px-2 py-1.5 text-left font-medium">Loại</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">KL</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Đã khớp</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Giá đặt</th>
            <th scope="col" className="px-2 py-1.5 text-left font-medium">Trạng thái</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id} className="border-b last:border-b-0">
              <td className="figures px-2 py-1.5">{formatOrderTimeVn(order.createdAt)}</td>
              <td className="px-2 py-1.5 font-medium">{order.symbol}</td>
              <td className="px-2 py-1.5">{SIDE_LABELS[order.side] ?? order.side}</td>
              <td className="px-2 py-1.5">{order.orderType}</td>
              <td className="figures px-2 py-1.5 text-right">{formatNumber(order.quantity)}</td>
              <td className="figures px-2 py-1.5 text-right">{formatNumber(order.filledQuantity)}</td>
              <td className="figures px-2 py-1.5 text-right">
                {formatOrderLimitPrice(order.limitPrice, order.priceScale)}
              </td>
              <td className="px-2 py-1.5">{ORDER_STATUS_LABELS[order.status] ?? order.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TopOrdersPanel({
  seasonId,
  rank,
  onClose,
}: {
  readonly seasonId: string;
  readonly rank: number;
  readonly onClose: () => void;
}) {
  const ordersQuery = useTopStandingOrders(seasonId, rank);
  return (
    <section aria-label={`Lệnh giao dịch hạng ${rank}`} className="panel space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Lệnh giao dịch hạng {rank}</h2>
        <Button type="button" variant="outline" size="sm" onClick={onClose} className="h-7 px-2 text-xs">
          Đóng
        </Button>
      </div>
      {ordersQuery.isLoading && <p className="text-xs text-muted-foreground">Đang tải danh sách lệnh…</p>}
      {ordersQuery.isError && (
        <p role="alert" className="text-xs text-destructive">
          {messageForError(ordersQuery.error)}
        </p>
      )}
      {ordersQuery.data && <TopOrdersTable orders={ordersQuery.data.orders} />}
    </section>
  );
}

function SeasonHeaderCard(properties: SeasonJoinActionProperties) {
  const { season } = properties;
  const scopeNote = seasonScopeNote(season.market);
  return (
    <section className="panel space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">{season.name}</h1>
          <p className="text-xs text-muted-foreground">
            Trạng thái: <span className="font-medium text-foreground">{SEASON_STATUS_LABELS[season.status]}</span>
          </p>
        </div>
        <SeasonJoinAction {...properties} />
      </div>
      <dl className="grid grid-cols-1 gap-2 border-t pt-3 text-xs sm:grid-cols-4">
        <div>
          <dt className="text-muted-foreground">Sàn</dt>
          <dd className="font-medium">{seasonMarketLabel(season.market)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Thời gian thi đấu</dt>
          <dd className="font-medium">
            {formatIsoDateVn(season.startsOn)} – {formatIsoDateVn(season.endsOn)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Loại tài khoản</dt>
          <dd className="font-medium">{SEASON_KIND_LABELS[season.accountKind]}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Vốn ban đầu</dt>
          <dd className="figures font-medium">{formatSeasonCash(season.initialCash, season.market)}</dd>
        </div>
      </dl>
      {scopeNote !== null && <p className="text-xs text-muted-foreground">{scopeNote}</p>}
      <SeasonRulesBox rules={season.rules} />
    </section>
  );
}

function StandingsSection({
  market,
  standingsQuery,
  isFinished,
  selectedRank,
  onSelectRank,
}: {
  readonly market: SeasonMarket;
  readonly standingsQuery: ReturnType<typeof useSeasonStandings>;
  readonly isFinished: boolean;
  readonly selectedRank: number | null;
  readonly onSelectRank: (rank: number) => void;
}) {
  return (
    <section aria-label="Bảng xếp hạng mùa giải" className="space-y-2">
      <h2 className="text-base font-semibold">Bảng xếp hạng</h2>
      <p className="text-xs text-muted-foreground">{standingsUpdateNote(market)}</p>
      {standingsQuery.isLoading && <p className="text-sm text-muted-foreground">Đang tải bảng xếp hạng…</p>}
      {standingsQuery.isError && (
        <p role="alert" className="text-sm text-destructive">{messageForError(standingsQuery.error)}</p>
      )}
      {standingsQuery.data && (
        <StandingsTable
          data={standingsQuery.data}
          isFinished={isFinished}
          selectedRank={selectedRank}
          onSelectRank={onSelectRank}
        />
      )}
    </section>
  );
}

export function SeasonDetailPage({ id }: { readonly id: string }) {
  const { me } = useMe();
  const seasonQuery = useSeason(id);
  const standingsQuery = useSeasonStandings(id);
  const mySeasonsQuery = useMySeasons(me !== null);
  const joinMutation = useJoinSeason(id);
  const [selectedRank, setSelectedRank] = useState<number | null>(null);

  const handleJoin = useCallback(() => joinMutation.mutate(), [joinMutation]);
  const handleCloseOrders = useCallback(() => setSelectedRank(null), []);
  const myEntry = mySeasonsQuery.data?.find((entry) => entry.seasonId === id);

  if (seasonQuery.isLoading) {
    return <main className="mx-auto max-w-5xl p-4 text-sm text-muted-foreground">Đang tải mùa giải…</main>;
  }
  if (seasonQuery.isError || !seasonQuery.data) {
    return (
      <main className="mx-auto max-w-5xl space-y-3 p-4">
        <Link to="/seasons" className="text-xs text-primary hover:underline">← Quay lại danh sách mùa giải</Link>
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {seasonQuery.isError ? messageForError(seasonQuery.error) : "Không tìm thấy mùa giải."}
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <div>
        <Link to="/seasons" className="text-xs text-primary hover:underline">← Danh sách mùa giải</Link>
      </div>
      <SeasonHeaderCard
        season={seasonQuery.data}
        me={me}
        myEntry={myEntry}
        joined={joinMutation.isSuccess}
        joining={joinMutation.isPending}
        joinError={joinMutation.error}
        onJoin={handleJoin}
      />
      <StandingsSection
        market={seasonQuery.data.market}
        standingsQuery={standingsQuery}
        isFinished={seasonQuery.data.status === "finished"}
        selectedRank={selectedRank}
        onSelectRank={setSelectedRank}
      />
      {selectedRank !== null && (
        <TopOrdersPanel seasonId={id} rank={selectedRank} onClose={handleCloseOrders} />
      )}
    </main>
  );
}
