import { JOURNAL_NOTE_MAX, JOURNAL_TAG_MAX, type OrderNote, type OrderNoteBody } from "@gemtrade/contracts";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";

import { Button } from "@/components/ui/button";

import { formatInteger } from "./journal-format";

interface NoteEditorProperties {
  readonly orderId: string;
  readonly note: OrderNote | undefined;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onSave: (body: OrderNoteBody) => void;
  readonly onClose: () => void;
}

interface NoteFieldProperties {
  readonly label: string;
  readonly value: string;
  readonly rows: number;
  readonly onChange: (value: string) => void;
}

function NoteField({ label, value, rows, onChange }: NoteFieldProperties) {
  const handleChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value), [onChange]);
  return (
    <label className="block space-y-1 text-xs">
      <span className="flex justify-between text-muted-foreground">
        <span>{label}</span>
        <span>{`${formatInteger(value.length)}/${formatInteger(JOURNAL_NOTE_MAX)}`}</span>
      </span>
      <textarea value={value} maxLength={JOURNAL_NOTE_MAX} onChange={handleChange} rows={rows} className="w-full rounded-md border bg-background p-2 text-sm" />
    </label>
  );
}

const REASON_ROWS = 3;
const EXIT_PLAN_ROWS = 2;

export function NoteEditor({ orderId, note, saving, error, onSave, onClose }: NoteEditorProperties) {
  const [reason, setReason] = useState(note?.reason ?? "");
  const [exitPlan, setExitPlan] = useState(note?.exitPlan ?? "");
  const [tag, setTag] = useState(note?.tag ?? "");
  const handleTagChange = useCallback((event: ChangeEvent<HTMLInputElement>) => setTag(event.target.value), []);
  const handleSubmit = useCallback((event: FormEvent) => {
    event.preventDefault();
    const trimmedTag = tag.trim();
    onSave({ reason, exitPlan, tag: trimmedTag === "" ? null : trimmedTag });
  }, [exitPlan, onSave, reason, tag]);
  return (
    <form aria-label="Ghi chú lệnh" onSubmit={handleSubmit} className="space-y-3 rounded-md border bg-panel p-4" data-order-id={orderId}>
      <NoteField label="Lý do vào lệnh" value={reason} rows={REASON_ROWS} onChange={setReason} />
      <NoteField label="Kế hoạch thoát" value={exitPlan} rows={EXIT_PLAN_ROWS} onChange={setExitPlan} />
      <label className="block space-y-1 text-xs">
        <span className="text-muted-foreground">Nhãn</span>
        <input value={tag} maxLength={JOURNAL_TAG_MAX} onChange={handleTagChange} className="w-full rounded-md border bg-background px-2 py-1 text-sm" />
      </label>
      {error && <p role="alert" className="text-xs text-down">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>Lưu</Button>
        <Button type="button" size="sm" variant="outline" onClick={onClose}>Đóng</Button>
      </div>
    </form>
  );
}
