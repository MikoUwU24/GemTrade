import { BOARD_COLUMN_IDS, type BoardColumnId, type BoardColumns } from "@gemtrade/contracts";
import type { SortKey } from "./board-sort";

interface BoardColumnMeta {
  readonly label: string;
  readonly sortKey?: SortKey;
  readonly align?: "center";
}

export const BOARD_COLUMN_META: Readonly<Record<BoardColumnId, BoardColumnMeta>> = {
  symbol: { label: "Mã", sortKey: "symbol" },
  ceil: { label: "Trần" },
  floor: { label: "Sàn" },
  ref: { label: "TC" },
  price: { label: "Khớp", sortKey: "price" },
  band: { label: "Biên độ", align: "center" },
  change: { label: "+/−", sortKey: "change" },
  percent: { label: "%", sortKey: "percent" },
  volume: { label: "Tổng KL", sortKey: "volume" },
  bid3: { label: "Mua 3" },
  bid2: { label: "Mua 2" },
  bid1: { label: "Mua 1" },
  ask1: { label: "Bán 1" },
  ask2: { label: "Bán 2" },
  ask3: { label: "Bán 3" },
  high: { label: "Cao" },
  low: { label: "Thấp" },
  foreignNet: { label: "NN ròng" },
};

export const ALL_BOARD_COLUMNS: readonly BoardColumnId[] = BOARD_COLUMN_IDS;

/**
 * Columns to draw, in order: the saved order, then any column added since it was saved, minus hidden ones.
 * `symbol` always stays first and visible (spec §6.2).
 */
export function visibleColumns(settings: BoardColumns | null): readonly BoardColumnId[] {
  if (settings === null) return ALL_BOARD_COLUMNS;
  const ordered = [...settings.order, ...ALL_BOARD_COLUMNS.filter((id) => !settings.order.includes(id))];
  const rest = ordered.filter((id) => id !== "symbol" && !settings.hidden.includes(id));
  return ["symbol", ...rest];
}
