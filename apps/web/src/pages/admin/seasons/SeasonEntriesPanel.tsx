import type { AdminSeasonEntry, Season } from "@gemtrade/contracts";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { messageForError } from "../../../auth/error-messages";
import { DISQUALIFY_REASON_MAX_LENGTH, validateDisqualifyReason } from "./season-form";
import { useAdminSeasonEntries, useDisqualifyParticipant } from "./use-admin-seasons";

function EntryRow({
  entry,
  onSelectDisqualify,
}: {
  readonly entry: AdminSeasonEntry;
  readonly onSelectDisqualify: (entry: AdminSeasonEntry) => void;
}) {
  const handleClick = useCallback(() => onSelectDisqualify(entry), [entry, onSelectDisqualify]);
  const isDisqualified = entry.status === "disqualified";
  return (
    <tr className="border-b last:border-b-0">
      <td className="px-3 py-2">{entry.email}</td>
      <td className="px-3 py-2 font-medium">{entry.nickname}</td>
      <td className="px-3 py-2">
        <span className={isDisqualified ? "text-destructive" : "text-emerald-700 dark:text-emerald-300"}>
          {isDisqualified ? "Đã bị loại" : "Đang thi đấu"}
        </span>
      </td>
      <td className="px-3 py-2 text-muted-foreground">{entry.disqualifiedReason ?? "—"}</td>
      <td className="px-3 py-2 text-right">
        {!isDisqualified && (
          <Button type="button" variant="destructive" size="sm" onClick={handleClick}>
            Loại thí sinh
          </Button>
        )}
      </td>
    </tr>
  );
}

function DisqualifyFormFields({
  entry,
  reason,
  errorText,
  onChangeReason,
}: {
  readonly entry: AdminSeasonEntry;
  readonly reason: string;
  readonly errorText: string | null;
  readonly onChangeReason: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <>
      <p className="text-sm font-medium">
        Loại thí sinh: {entry.nickname} ({entry.email})
      </p>
      <div className="space-y-1">
        <Label htmlFor="admin-disqualify-reason">Lý do loại</Label>
        <Input
          id="admin-disqualify-reason"
          value={reason}
          maxLength={DISQUALIFY_REASON_MAX_LENGTH}
          onChange={onChangeReason}
          placeholder="Nhập lý do loại (1–300 ký tự)"
        />
      </div>
      {errorText !== null && (
        <p role="alert" className="text-xs text-destructive">
          {errorText}
        </p>
      )}
    </>
  );
}

function DisqualifyForm({
  entry,
  isPending,
  apiError,
  onSubmitReason,
  onCancel,
}: {
  readonly entry: AdminSeasonEntry;
  readonly isPending: boolean;
  readonly apiError: unknown;
  readonly onSubmitReason: (userId: string, reason: string) => void;
  readonly onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setReason(event.target.value);
    setValidationError(null);
  }, []);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const result = validateDisqualifyReason(reason);
      if (!result.ok) {
        setValidationError(result.error);
        return;
      }
      setValidationError(null);
      onSubmitReason(entry.userId, result.reason);
    },
    [entry.userId, onSubmitReason, reason],
  );

  const isReasonValid = validateDisqualifyReason(reason).ok;
  const errorText = validationError ?? (apiError !== null ? messageForError(apiError) : null);

  return (
    <form onSubmit={handleSubmit} className="space-y-3 rounded-md border bg-muted/30 p-3">
      <DisqualifyFormFields entry={entry} reason={reason} errorText={errorText} onChangeReason={handleChange} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          Hủy
        </Button>
        <Button type="submit" variant="destructive" size="sm" disabled={!isReasonValid || isPending}>
          {isPending ? "Đang xử lý…" : "Xác nhận loại"}
        </Button>
      </div>
    </form>
  );
}

function EntriesTable({
  entries,
  onSelectDisqualify,
}: {
  readonly entries: readonly AdminSeasonEntry[];
  readonly onSelectDisqualify: (entry: AdminSeasonEntry) => void;
}) {
  if (entries.length === 0) {
    return <p className="text-sm text-muted-foreground">Chưa có thí sinh nào đăng ký mùa giải này.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">Email</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Biệt danh</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Trạng thái</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Lý do loại</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Thao tác</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <EntryRow key={entry.userId} entry={entry} onSelectDisqualify={onSelectDisqualify} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EntriesPanelHeader({
  seasonName,
  onClose,
}: {
  readonly seasonName: string;
  readonly onClose: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-base font-semibold">Danh sách thí sinh — {seasonName}</h2>
      <Button type="button" variant="outline" size="sm" onClick={onClose}>
        Đóng
      </Button>
    </div>
  );
}

export function SeasonEntriesPanel({
  season,
  onClose,
}: {
  readonly season: Season;
  readonly onClose: () => void;
}) {
  const entriesQuery = useAdminSeasonEntries(season.id);
  const disqualifyMutation = useDisqualifyParticipant(season.id);
  const [targetEntry, setTargetEntry] = useState<AdminSeasonEntry | null>(null);
  const { mutate: disqualify, reset: resetDisqualify } = disqualifyMutation;

  const handleSelectDisqualify = useCallback(
    (entry: AdminSeasonEntry) => { resetDisqualify(); setTargetEntry(entry); },
    [resetDisqualify],
  );
  const handleCancelDisqualify = useCallback(() => { resetDisqualify(); setTargetEntry(null); }, [resetDisqualify]);
  const handleSubmitDisqualify = useCallback(
    (userId: string, reason: string) => {
      disqualify({ userId, reason }, { onSuccess: () => setTargetEntry(null) });
    },
    [disqualify],
  );

  return (
    <section aria-label={`Danh sách thí sinh — ${season.name}`} className="panel space-y-3 p-4">
      <EntriesPanelHeader seasonName={season.name} onClose={onClose} />
      {entriesQuery.isLoading && <p className="text-sm text-muted-foreground">Đang tải danh sách thí sinh…</p>}
      {entriesQuery.isError && (
        <p role="alert" className="text-sm text-destructive">{messageForError(entriesQuery.error)}</p>
      )}
      {entriesQuery.data && <EntriesTable entries={entriesQuery.data} onSelectDisqualify={handleSelectDisqualify} />}
      {targetEntry !== null && (
        <DisqualifyForm
          key={targetEntry.userId}
          entry={targetEntry}
          isPending={disqualifyMutation.isPending}
          apiError={disqualifyMutation.error}
          onSubmitReason={handleSubmitDisqualify}
          onCancel={handleCancelDisqualify}
        />
      )}
    </section>
  );
}
