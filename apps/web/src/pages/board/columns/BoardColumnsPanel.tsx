import type { BoardColumnId, BoardColumns } from "@gemtrade/contracts";
import { useCallback, useState } from "react";
import { BOARD_COLUMN_META } from "../board-columns";
import type { ColumnAction } from "./column-settings";

interface ColumnRowProperties {
  readonly id: BoardColumnId;
  readonly index: number;
  readonly count: number;
  readonly hidden: boolean;
  readonly dispatch: (action: ColumnAction) => void;
}

function ColumnRow({ id, index, count, hidden, dispatch }: ColumnRowProperties) {
  const label = BOARD_COLUMN_META[id].label;
  const pinned = id === "symbol";
  const handleToggle = useCallback(() => dispatch({ type: "toggle", id }), [dispatch, id]);
  const handleUp = useCallback(() => dispatch({ type: "moveUp", id }), [dispatch, id]);
  const handleDown = useCallback(() => dispatch({ type: "moveDown", id }), [dispatch, id]);
  const button = "rounded border px-1.5 text-xs disabled:opacity-40";
  return (
    <li className="flex items-center gap-2 py-0.5 text-sm">
      <label className="flex flex-1 items-center gap-2">
        <input type="checkbox" checked={!hidden} disabled={pinned} onChange={handleToggle} />
        {label}
      </label>
      <button type="button" aria-label={`Đưa cột ${label} lên`} disabled={pinned || index <= 1} onClick={handleUp} className={button}>↑</button>
      <button type="button" aria-label={`Đưa cột ${label} xuống`} disabled={pinned || index >= count - 1} onClick={handleDown} className={button}>↓</button>
    </li>
  );
}

/** F-28 "Cột" panel: show/hide and reorder with buttons (keyboard accessible, no drag library). */
export function BoardColumnsPanel({ columns, dispatch }: { readonly columns: BoardColumns; readonly dispatch: (action: ColumnAction) => void }) {
  const [open, setOpen] = useState(false);
  const handleOpen = useCallback(() => setOpen((current) => !current), []);
  const handleReset = useCallback(() => dispatch({ type: "reset" }), [dispatch]);
  return (
    <div className="relative">
      <button type="button" aria-expanded={open} onClick={handleOpen} className="rounded border px-2 py-1 text-sm">Cột</button>
      {open && (
        <div role="dialog" aria-label="Tùy chỉnh cột" className="absolute right-0 z-30 mt-1 w-64 rounded-md border bg-popover p-2 shadow-md">
          <ul>
            {columns.order.map((id, index) => (
              <ColumnRow key={id} id={id} index={index} count={columns.order.length} hidden={columns.hidden.includes(id)} dispatch={dispatch} />
            ))}
          </ul>
          <button type="button" onClick={handleReset} className="mt-2 text-sm font-semibold text-primary">Mặc định</button>
        </div>
      )}
    </div>
  );
}
