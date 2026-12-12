import { BOARD_COLUMN_IDS, boardColumnsSchema, DEFAULT_BOARD_COLUMNS, type BoardColumnId, type BoardColumns } from "@gemtrade/contracts";

export type ColumnAction =
  | { readonly type: "moveUp" | "moveDown" | "toggle"; readonly id: BoardColumnId }
  | { readonly type: "reset" };

const PINNED: BoardColumnId = "symbol";

/** A full order (every column once, symbol first) from whatever was stored; columns added later go last. */
export function normalizeColumns(settings: BoardColumns | null): BoardColumns {
  if (settings === null) return DEFAULT_BOARD_COLUMNS;
  const known = settings.order.filter((id) => id !== PINNED);
  const missing = BOARD_COLUMN_IDS.filter((id) => id !== PINNED && !known.includes(id));
  return { order: [PINNED, ...known, ...missing], hidden: settings.hidden.filter((id) => id !== PINNED) };
}

function swap(order: readonly BoardColumnId[], from: number, to: number): BoardColumnId[] {
  const next = [...order];
  const moving = next[from];
  const other = next[to];
  if (moving === undefined || other === undefined) return next;
  next[from] = other;
  next[to] = moving;
  return next;
}

/** Spec §6.2 / RF11: symbol is never moved, never hidden, and nothing moves above it. */
export function reduceColumns(state: BoardColumns, action: ColumnAction): BoardColumns {
  if (action.type === "reset") return DEFAULT_BOARD_COLUMNS;
  if (action.id === PINNED) return state;
  const index = state.order.indexOf(action.id);
  if (action.type === "toggle") {
    const hidden = state.hidden.includes(action.id) ? state.hidden.filter((id) => id !== action.id) : [...state.hidden, action.id];
    return { ...state, hidden };
  }
  const target = action.type === "moveUp" ? index - 1 : index + 1;
  if (index < 0 || target < 1 || target >= state.order.length) return state;
  return { ...state, order: swap(state.order, index, target) };
}

/** Parsed settings or null; anything malformed counts as "not saved". */
export function parseStoredColumns(raw: string | null): BoardColumns | null {
  if (raw === null) return null;
  try {
    const parsed = boardColumnsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
