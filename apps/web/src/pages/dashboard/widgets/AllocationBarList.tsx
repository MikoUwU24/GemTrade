const PERCENT_SCALE = 100;
const PERCENT_DECIMALS = 1;

export interface AllocationSlice {
  readonly label: string;
  readonly value: number;
  readonly sharePct: number;
}

/** Largest first; empty when nothing has value. */
export function toAllocationSlices(valueByLabel: ReadonlyMap<string, number>): readonly AllocationSlice[] {
  const total = [...valueByLabel.values()].reduce((sum, value) => sum + value, 0);
  if (total <= 0) return [];
  return [...valueByLabel.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value, sharePct: (value / total) * PERCENT_SCALE }));
}

export function AllocationBarList({
  slices,
  formatValue,
}: {
  readonly slices: readonly AllocationSlice[];
  readonly formatValue: (value: number) => string;
}) {
  return (
    <ul className="flex flex-col gap-2.5 text-xs">
      {slices.map((slice) => (
        <li key={slice.label} className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{slice.label}</span>
            <span className="figures shrink-0 text-muted-foreground">
              {slice.sharePct.toFixed(PERCENT_DECIMALS).replace(".", ",")}% ({formatValue(slice.value)})
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.min(PERCENT_SCALE, slice.sharePct)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
