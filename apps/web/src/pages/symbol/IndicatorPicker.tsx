import { INDICATOR_CATALOG, type IndicatorId, type IndicatorParams } from "@gemtrade/contracts";
import { XIcon } from "lucide-react";
import { useCallback, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { canAddIndicator, MAX_SMA_LINES } from "../../chart-data";
import { IndicatorForm } from "./IndicatorForm";
import { CATALOG_BY_ID, indicatorLabel } from "./indicator-label";

const SMA_LIMIT_NOTE = `Tối đa ${MAX_SMA_LINES} đường SMA`;
const ALREADY_ACTIVE_NOTE = "Đã bật";

function blockedNote(active: readonly IndicatorParams[], id: IndicatorId): string | undefined {
  if (canAddIndicator(active, id)) return undefined;
  return id === "sma" ? SMA_LIMIT_NOTE : ALREADY_ACTIVE_NOTE;
}

interface ActiveChipProperties {
  readonly index: number;
  readonly label: string;
  readonly onRemove: (index: number) => void;
}

function ActiveChip({ index, label, onRemove }: ActiveChipProperties) {
  const handleRemove = useCallback(() => onRemove(index), [index, onRemove]);
  return (
    <li className="flex items-center gap-1 rounded-md border px-2 py-1 text-xs">
      {label}
      <Button type="button" size="icon-xs" variant="ghost" aria-label={`Bỏ ${label}`} onClick={handleRemove}>
        <XIcon />
      </Button>
    </li>
  );
}

interface CatalogEntryProperties {
  readonly id: IndicatorId;
  readonly label: string;
  readonly note: string | undefined;
  readonly onSelect: (id: IndicatorId) => void;
}

function CatalogEntry({ id, label, note, onSelect }: CatalogEntryProperties) {
  const noteId = useId();
  const handleSelect = useCallback(() => onSelect(id), [id, onSelect]);
  return (
    <li className="flex items-center justify-between gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-label={`Thêm ${label}`}
        aria-describedby={note === undefined ? undefined : noteId}
        disabled={note !== undefined}
        onClick={handleSelect}
      >
        + {label}
      </Button>
      {note !== undefined && (
        <span id={noteId} className="text-xs text-muted-foreground">
          {note}
        </span>
      )}
    </li>
  );
}

interface IndicatorPickerProperties {
  readonly active: readonly IndicatorParams[];
  readonly onChange: (next: readonly IndicatorParams[]) => void;
}

export function IndicatorPicker({ active, onChange }: IndicatorPickerProperties) {
  const [editingId, setEditingId] = useState<IndicatorId | null>(null);
  const editingSpec = editingId === null ? undefined : CATALOG_BY_ID.get(editingId);

  const handleAdd = useCallback(
    (params: IndicatorParams) => {
      onChange([...active, params]);
      setEditingId(null);
    },
    [active, onChange],
  );
  const handleRemove = useCallback(
    (removedIndex: number) => onChange(active.filter((_, index) => index !== removedIndex)),
    [active, onChange],
  );
  const handleCancel = useCallback(() => setEditingId(null), []);

  return (
    <section aria-label="Chỉ báo" className="flex w-64 shrink-0 flex-col gap-3">
      <h2 className="text-sm font-semibold">Chỉ báo</h2>
      <ul className="flex flex-wrap gap-1">
        {active.map((params, index) => (
          <ActiveChip key={`${index}-${indicatorLabel(params)}`} index={index} label={indicatorLabel(params)} onRemove={handleRemove} />
        ))}
      </ul>
      <ul className="flex flex-col gap-1">
        {INDICATOR_CATALOG.map((spec) => (
          <CatalogEntry key={spec.id} id={spec.id} label={spec.label} note={blockedNote(active, spec.id)} onSelect={setEditingId} />
        ))}
      </ul>
      {editingSpec && <IndicatorForm key={editingSpec.id} spec={editingSpec} onSubmit={handleAdd} onCancel={handleCancel} />}
    </section>
  );
}
