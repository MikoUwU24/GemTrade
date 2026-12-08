import type { AccountSummary } from "@gemtrade/contracts";
import { useCallback, useMemo, type ChangeEvent } from "react";

export interface PeriodSelectProperties {
  readonly accounts: readonly AccountSummary[];
  readonly selectedId: string;
  readonly seasonNamesById?: ReadonlyMap<string, string>;
  readonly onSelect: (accountId: string) => void;
}

function competitionStatusSuffix(status: AccountSummary["status"]): string {
  if (status === "active") return "";
  if (status === "frozen") return " (đã đóng băng)";
  return " (đã đóng)";
}

function accountOptionLabel(
  account: AccountSummary,
  seasonNamesById?: ReadonlyMap<string, string>,
): string {
  if (account.purpose === "competition") {
    const seasonName = account.seasonId ? seasonNamesById?.get(account.seasonId) : undefined;
    const baseLabel = seasonName ? `Thi đấu: ${seasonName}` : "Thi đấu";
    return `${baseLabel}${competitionStatusSuffix(account.status)}`;
  }
  return `Giai đoạn ${account.periodNo}${account.status === "active" ? " (đang dùng)" : ""}`;
}

function compareAccounts(first: AccountSummary, second: AccountSummary): number {
  if (first.purpose !== second.purpose) {
    return first.purpose === "personal" ? -1 : 1;
  }
  if (first.purpose === "competition") {
    if (first.status !== second.status) return first.status === "active" ? -1 : 1;
    return second.createdAt.localeCompare(first.createdAt);
  }
  return second.periodNo - first.periodNo;
}

export function PeriodSelect({
  accounts,
  selectedId,
  seasonNamesById,
  onSelect,
}: PeriodSelectProperties) {
  const sorted = useMemo(() => [...accounts].sort(compareAccounts), [accounts]);

  const handleChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      onSelect(event.target.value);
    },
    [onSelect],
  );

  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="text-muted-foreground">Giai đoạn</span>
      <select
        value={selectedId}
        onChange={handleChange}
        className="rounded-md border bg-background px-2.5 py-1 text-sm"
      >
        {sorted.map((account) => (
          <option key={account.id} value={account.id}>
            {accountOptionLabel(account, seasonNamesById)}
          </option>
        ))}
      </select>
    </label>
  );
}
