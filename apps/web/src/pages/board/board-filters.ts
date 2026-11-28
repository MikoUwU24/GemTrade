const DEFAULT_BUFFER = 20;

export interface BoardFilterOption {
  readonly value: string;
  readonly label: string;
}

export interface WatchlistSummary {
  readonly id: string;
  readonly name: string;
}

const STATIC_FILTER_OPTIONS: readonly BoardFilterOption[] = [
  { value: "VN30", label: "VN30" },
  { value: "HOSE", label: "HOSE" },
  { value: "HNX", label: "HNX" },
  { value: "UPCOM", label: "UPCOM" },
  { value: "FUT", label: "Phái sinh" },
  { value: "CW", label: "Chứng quyền" },
];

export function visibleWindow(
  startIndex: number,
  endIndex: number,
  totalOrOptions: number | { readonly total: number; readonly buffer?: number },
): [number, number] {
  const total = typeof totalOrOptions === "number" ? totalOrOptions : totalOrOptions.total;
  const buffer =
    typeof totalOrOptions === "number" ? DEFAULT_BUFFER : (totalOrOptions.buffer ?? DEFAULT_BUFFER);
  if (total <= 0) return [0, -1];
  const from = Math.max(0, startIndex - buffer);
  const to = Math.min(total - 1, endIndex + buffer);
  return [from, to];
}

export function boardFilterOptions(watchlists: readonly WatchlistSummary[]): BoardFilterOption[] {
  const dynamicOptions = watchlists.map((item) => ({
    value: `watchlist:${item.id}`,
    label: item.name,
  }));
  return [...STATIC_FILTER_OPTIONS, ...dynamicOptions];
}
