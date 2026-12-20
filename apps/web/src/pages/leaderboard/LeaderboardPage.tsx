import {
  LEADERBOARD_RANGES,
  LEADERBOARD_KINDS,
  type LeaderboardRange,
  type LeaderboardRow,
  type LeaderboardKind,
} from "@gemtrade/contracts";
import { useCallback, useState } from "react";
import { messageForError } from "../../auth/error-messages";
import { SEASON_KIND_LABELS } from "../seasons/season-display";
import {
  formatIsoDateVn,
  formatPercentVn,
  formatSignedPercentVn,
} from "../seasons/use-seasons";
import { useLeaderboard } from "./use-leaderboard";

const RANGE_LABELS: Readonly<Record<LeaderboardRange, string>> = {
  "1m": "1 tháng",
  "3m": "3 tháng",
};

function ToggleOptionButton<T extends string>({
  value,
  label,
  selected,
  onSelect,
}: {
  readonly value: T;
  readonly label: string;
  readonly selected: boolean;
  readonly onSelect: (next: T) => void;
}) {
  const handleClick = useCallback(() => onSelect(value), [onSelect, value]);
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={handleClick}
      className={`rounded px-3 py-1 text-xs font-medium ${
        selected ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
      }`}
    >
      {label}
    </button>
  );
}

function LeaderboardTable({
  rows,
  asOf,
}: {
  readonly rows: readonly LeaderboardRow[];
  readonly asOf: string | null;
}) {
  if (rows.length === 0) {
    return (
      <div className="panel p-6 text-center text-sm text-muted-foreground">
        Chưa có nhà đầu tư nào công khai hiệu suất trong kỳ này.
      </div>
    );
  }

  return (
    <div className="panel overflow-x-auto">
      {asOf && (
        <div className="border-b px-3 py-2 text-xs text-muted-foreground">
          Cập nhật đến ngày {formatIsoDateVn(asOf)}
        </div>
      )}
      <table className="w-full text-sm">
        <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">Hạng</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Biệt danh</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">TWR</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Max Drawdown</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.rank}-${row.nickname}`} className="border-b last:border-b-0">
              <td className="figures px-3 py-2 font-medium">{row.rank}</td>
              <td className="px-3 py-2 font-medium">{row.nickname}</td>
              <td className={`figures px-3 py-2 text-right ${row.twr > 0 ? "text-up" : row.twr < 0 ? "text-down" : ""}`}>
                {formatSignedPercentVn(row.twr)}
              </td>
              <td className="figures px-3 py-2 text-right">{formatPercentVn(row.maxDrawdown)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LeaderboardPage() {
  const [range, setRange] = useState<LeaderboardRange>("1m");
  const [kind, setKind] = useState<LeaderboardKind>("base");
  const query = useLeaderboard(range, kind);

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Bảng xếp hạng</h1>
          <p className="text-xs text-muted-foreground">
            Xếp hạng hiệu suất cá nhân của các tài khoản bật tùy chọn công khai hiệu suất.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Khoảng thời gian" className="flex gap-1 rounded-md border p-0.5">
            {LEADERBOARD_RANGES.map((item) => (
              <ToggleOptionButton
                key={item}
                value={item}
                label={RANGE_LABELS[item]}
                selected={range === item}
                onSelect={setRange}
              />
            ))}
          </div>
          <div role="group" aria-label="Loại tài khoản" className="flex gap-1 rounded-md border p-0.5">
            {LEADERBOARD_KINDS.map((item) => (
              <ToggleOptionButton
                key={item}
                value={item}
                label={SEASON_KIND_LABELS[item]}
                selected={kind === item}
                onSelect={setKind}
              />
            ))}
          </div>
        </div>
      </div>

      {query.isLoading && <p className="text-sm text-muted-foreground">Đang tải bảng xếp hạng…</p>}
      {query.isError && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {messageForError(query.error)}
        </p>
      )}
      {query.data && <LeaderboardTable rows={query.data.rows} asOf={query.data.asOf} />}
    </main>
  );
}
