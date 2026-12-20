import type { Season } from "@gemtrade/contracts";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { formatSeasonCash, SEASON_KIND_LABELS, seasonMarketLabel } from "../../seasons/season-display";
import { formatIsoDateVn, SEASON_STATUS_LABELS } from "../../seasons/use-seasons";

interface SeasonRowProperties {
  readonly season: Season;
  readonly isSelected: boolean;
  readonly isConfirmingCancel: boolean;
  readonly isMutating: boolean;
  readonly onSelectEntries: (seasonId: string) => void;
  readonly onEdit: (season: Season) => void;
  readonly onRequestCancel: (seasonId: string) => void;
  readonly onConfirmCancel: (seasonId: string) => void;
  readonly onAbortCancel: () => void;
}

function SeasonCancelControls({
  season,
  isUpcoming,
  isConfirmingCancel,
  isMutating,
  onRequestCancel,
  onConfirmCancel,
  onAbortCancel,
}: {
  readonly season: Season;
  readonly isUpcoming: boolean;
  readonly isConfirmingCancel: boolean;
  readonly isMutating: boolean;
  readonly onRequestCancel: (seasonId: string) => void;
  readonly onConfirmCancel: (seasonId: string) => void;
  readonly onAbortCancel: () => void;
}) {
  const handleRequestCancel = useCallback(() => onRequestCancel(season.id), [onRequestCancel, season.id]);
  const handleConfirmCancel = useCallback(() => onConfirmCancel(season.id), [onConfirmCancel, season.id]);

  if (isConfirmingCancel && isUpcoming) {
    return (
      <>
        <Button type="button" variant="destructive" size="sm" disabled={isMutating} onClick={handleConfirmCancel}>
          Xác nhận hủy
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={isMutating} onClick={onAbortCancel}>
          Không
        </Button>
      </>
    );
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={!isUpcoming || isMutating}
      onClick={handleRequestCancel}
    >
      Hủy mùa giải
    </Button>
  );
}

function AdminSeasonRow({
  season,
  isSelected,
  isConfirmingCancel,
  isMutating,
  onSelectEntries,
  onEdit,
  onRequestCancel,
  onConfirmCancel,
  onAbortCancel,
}: SeasonRowProperties) {
  const isUpcoming = season.status === "upcoming";
  const handleSelect = useCallback(() => onSelectEntries(season.id), [onSelectEntries, season.id]);
  const handleEdit = useCallback(() => onEdit(season), [onEdit, season]);

  return (
    <tr className="border-b last:border-b-0">
      <td className="px-3 py-2 font-medium">{season.name}</td>
      <td className="px-3 py-2">{seasonMarketLabel(season.market)}</td>
      <td className="px-3 py-2">{SEASON_STATUS_LABELS[season.status]}</td>
      <td className="figures px-3 py-2">
        {formatIsoDateVn(season.startsOn)} – {formatIsoDateVn(season.endsOn)}
      </td>
      <td className="px-3 py-2">{SEASON_KIND_LABELS[season.accountKind]}</td>
      <td className="figures px-3 py-2 text-right">{formatSeasonCash(season.initialCash, season.market)}</td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button type="button" variant={isSelected ? "default" : "outline"} size="sm" onClick={handleSelect}>
            Thí sinh
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={!isUpcoming || isMutating} onClick={handleEdit}>
            Chỉnh sửa
          </Button>
          <SeasonCancelControls
            season={season}
            isUpcoming={isUpcoming}
            isConfirmingCancel={isConfirmingCancel}
            isMutating={isMutating}
            onRequestCancel={onRequestCancel}
            onConfirmCancel={onConfirmCancel}
            onAbortCancel={onAbortCancel}
          />
          {!isUpcoming && <span className="text-xs text-muted-foreground">Đã khóa</span>}
        </div>
      </td>
    </tr>
  );
}

function SeasonsTableHeader() {
  return (
    <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
      <tr>
        <th scope="col" className="px-3 py-2 text-left font-medium">Tên mùa giải</th>
        <th scope="col" className="px-3 py-2 text-left font-medium">Sàn</th>
        <th scope="col" className="px-3 py-2 text-left font-medium">Trạng thái</th>
        <th scope="col" className="px-3 py-2 text-left font-medium">Thời gian</th>
        <th scope="col" className="px-3 py-2 text-left font-medium">Loại TK</th>
        <th scope="col" className="px-3 py-2 text-right font-medium">Vốn ban đầu</th>
        <th scope="col" className="px-3 py-2 text-right font-medium">Thao tác</th>
      </tr>
    </thead>
  );
}

interface AdminSeasonsTableProperties {
  readonly seasons: readonly Season[];
  readonly selectedSeasonId: string | null;
  readonly confirmingCancelId: string | null;
  readonly isMutating: boolean;
  readonly onSelectEntries: (seasonId: string) => void;
  readonly onEdit: (season: Season) => void;
  readonly onRequestCancel: (seasonId: string) => void;
  readonly onConfirmCancel: (seasonId: string) => void;
  readonly onAbortCancel: () => void;
}

export function AdminSeasonsTable({
  seasons,
  selectedSeasonId,
  confirmingCancelId,
  isMutating,
  onSelectEntries,
  onEdit,
  onRequestCancel,
  onConfirmCancel,
  onAbortCancel,
}: AdminSeasonsTableProperties) {
  if (seasons.length === 0) {
    return (
      <div className="panel p-6 text-center text-sm text-muted-foreground">
        Chưa có mùa giải nào. Hãy tạo mùa giải mới ở trên.
      </div>
    );
  }
  return (
    <div className="panel overflow-x-auto">
      <table className="w-full text-sm">
        <SeasonsTableHeader />
        <tbody>
          {seasons.map((season) => (
            <AdminSeasonRow
              key={season.id}
              season={season}
              isSelected={selectedSeasonId === season.id}
              isConfirmingCancel={confirmingCancelId === season.id}
              isMutating={isMutating}
              onSelectEntries={onSelectEntries}
              onEdit={onEdit}
              onRequestCancel={onRequestCancel}
              onConfirmCancel={onConfirmCancel}
              onAbortCancel={onAbortCancel}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
