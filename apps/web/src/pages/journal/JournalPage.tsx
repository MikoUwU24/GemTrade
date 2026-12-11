import type { AccountKind, AccountSummary, JournalResponse, OrderNoteBody } from "@gemtrade/contracts";
import { useCallback, useMemo, useState } from "react";

import { messageForError } from "../../auth/error-messages";
import { PeriodSelect } from "../../trading/PeriodSelect";
import { useAccounts } from "../../trading/use-trading";
import { ExportButtons } from "./ExportButtons";
import type { CsvExportKind } from "./journal-api";
import { NoteEditor } from "./NoteEditor";
import { SummaryCards } from "./SummaryCards";
import { TripsTable } from "./TripsTable";
import { useCsvExport, useJournal, useSaveNote } from "./use-journal";

const KINDS: readonly { readonly kind: AccountKind; readonly label: string }[] = [
  { kind: "base", label: "Cơ sở" },
  { kind: "derivatives", label: "Phái sinh" },
];

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function defaultAccount(accounts: readonly AccountSummary[]): AccountSummary | undefined {
  return accounts.find((account) => account.purpose === "personal" && account.status === "active") ?? accounts[0];
}

function useJournalActions(accountId: string) {
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const saveNote = useSaveNote(accountId);
  const csvExport = useCsvExport(accountId);
  const { mutate: mutateNote } = saveNote;
  const { mutate: mutateExport } = csvExport;
  const handleExport = useCallback((kind: CsvExportKind) => {
    mutateExport(kind, { onSuccess: ({ blob, filename }) => triggerDownload(blob, filename ?? `gemtrade-${kind}.csv`) });
  }, [mutateExport]);
  const handleSave = useCallback((body: OrderNoteBody) => {
    if (editingOrderId) mutateNote({ orderId: editingOrderId, body });
  }, [editingOrderId, mutateNote]);
  const handleClose = useCallback(() => setEditingOrderId(null), []);
  return { editingOrderId, setEditingOrderId, saveNote, csvExport, handleExport, handleSave, handleClose };
}

function JournalBody({ accountId, journal }: { readonly accountId: string; readonly journal: JournalResponse }) {
  const actions = useJournalActions(accountId);
  const { editingOrderId, saveNote, csvExport } = actions;
  return (
    <div className="space-y-4">
      <SummaryCards summary={journal.summary} />
      <ExportButtons
        exportsLeft={journal.exportsLeftToday}
        busy={csvExport.isPending}
        error={csvExport.error ? messageForError(csvExport.error) : null}
        onExport={actions.handleExport}
      />
      {editingOrderId && (
        <NoteEditor
          key={editingOrderId}
          orderId={editingOrderId}
          note={journal.notes.find((note) => note.orderId === editingOrderId)}
          saving={saveNote.isPending}
          error={saveNote.error ? messageForError(saveNote.error) : null}
          onSave={actions.handleSave}
          onClose={actions.handleClose}
        />
      )}
      <TripsTable trips={journal.trips} selectedOrderId={editingOrderId} onEditNote={actions.setEditingOrderId} />
    </div>
  );
}

interface KindButtonProperties {
  readonly kind: AccountKind;
  readonly label: string;
  readonly active: boolean;
  readonly onSelect: (kind: AccountKind) => void;
}

function KindButton({ kind, label, active, onSelect }: KindButtonProperties) {
  const handleClick = useCallback(() => onSelect(kind), [kind, onSelect]);
  return (
    <button type="button" aria-pressed={active} onClick={handleClick}
      className={`rounded px-3 py-1 font-medium ${active ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
      {label}
    </button>
  );
}

export function JournalPage() {
  const accountsQuery = useAccounts();
  const [kind, setKind] = useState<AccountKind>("base");
  const [chosenId, setChosenId] = useState<string | undefined>();
  const kindAccounts = useMemo(() => (accountsQuery.data ?? []).filter((account) => account.kind === kind), [accountsQuery.data, kind]);
  const selected = kindAccounts.find((account) => account.id === chosenId) ?? defaultAccount(kindAccounts);
  const journal = useJournal(selected?.id);
  const handleKind = useCallback((next: AccountKind) => {
    setKind(next);
    setChosenId(undefined);
  }, []);

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold">Nhật ký giao dịch</h1>
        <div className="flex gap-1 rounded-md border p-0.5 text-xs">
          {KINDS.map((item) => <KindButton key={item.kind} kind={item.kind} label={item.label} active={kind === item.kind} onSelect={handleKind} />)}
        </div>
        {selected && <PeriodSelect accounts={kindAccounts} selectedId={selected.id} onSelect={setChosenId} />}
      </div>
      {journal.error && <p role="alert" className="text-sm text-down">{messageForError(journal.error)}</p>}
      {selected && journal.data && <JournalBody accountId={selected.id} journal={journal.data} />}
    </main>
  );
}
