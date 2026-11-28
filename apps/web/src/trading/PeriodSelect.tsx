import type { AccountSummary } from "@gemtrade/contracts";
import { useCallback, useMemo, type ChangeEvent } from "react";

export interface PeriodSelectProperties {
  readonly accounts: readonly AccountSummary[];
  readonly selectedId: string;
  readonly onSelect: (accountId: string) => void;
}

export function PeriodSelect({ accounts, selectedId, onSelect }: PeriodSelectProperties) {
  const sorted = useMemo(
    () => [...accounts].sort((first, second) => second.periodNo - first.periodNo),
    [accounts],
  );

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
            {`Giai đoạn ${account.periodNo} (${account.status === "active" ? "Đang hoạt động" : "Đã đóng"})`}
          </option>
        ))}
      </select>
    </label>
  );
}
