import type { Season, SeasonWrite } from "@gemtrade/contracts";
import { useCallback, useState } from "react";
import { messageForError } from "../../../auth/error-messages";
import { useMe } from "../../../auth/use-me";
import { useToast } from "../../../components/Toaster";
import { useSeasons } from "../../seasons/use-seasons";
import { AdminSeasonsTable } from "./AdminSeasonsTable";
import { SeasonEntriesPanel } from "./SeasonEntriesPanel";
import { SeasonFormPanel } from "./SeasonFormPanel";
import { useCancelSeason, useCreateSeason, useUpdateSeason } from "./use-admin-seasons";

function useSeasonEditorActions(onStartEdit: () => void) {
  const toast = useToast();
  const createMutation = useCreateSeason();
  const updateMutation = useUpdateSeason();
  const [editingSeason, setEditingSeason] = useState<Season | null>(null);
  const [createResetCount, setCreateResetCount] = useState(0);
  const { mutate: createSeason, reset: resetCreate } = createMutation;
  const { mutate: updateSeason, reset: resetUpdate } = updateMutation;

  const handleSubmitPayload = useCallback(
    (payload: SeasonWrite) => {
      if (editingSeason !== null) {
        updateSeason(
          { seasonId: editingSeason.id, body: payload },
          { onSuccess: () => { setEditingSeason(null); toast("Đã cập nhật mùa giải."); } },
        );
        return;
      }
      createSeason(payload, {
        onSuccess: () => { setCreateResetCount((count) => count + 1); toast("Đã tạo mùa giải mới."); },
      });
    },
    [createSeason, editingSeason, toast, updateSeason],
  );

  const handleEdit = useCallback(
    (season: Season) => { resetCreate(); resetUpdate(); onStartEdit(); setEditingSeason(season); },
    [onStartEdit, resetCreate, resetUpdate],
  );
  const handleCancelEdit = useCallback(() => { resetUpdate(); setEditingSeason(null); }, [resetUpdate]);
  const clearEditingIfMatch = useCallback(
    (seasonId: string) => setEditingSeason((current) => (current?.id === seasonId ? null : current)),
    [],
  );

  return {
    editingSeason, createResetCount,
    isFormPending: createMutation.isPending || updateMutation.isPending,
    formApiError: editingSeason ? updateMutation.error : createMutation.error,
    handleSubmitPayload, handleEdit, handleCancelEdit, clearEditingIfMatch,
  };
}

function useSeasonCancelAction(
  clearEditingIfMatch: (seasonId: string) => void,
  setConfirmingCancelId: (seasonId: string | null) => void,
) {
  const toast = useToast();
  const cancelMutation = useCancelSeason();
  const { mutate: cancelSeason } = cancelMutation;

  const handleConfirmCancel = useCallback(
    (seasonId: string) => {
      cancelSeason(seasonId, {
        onSuccess: () => {
          setConfirmingCancelId(null);
          clearEditingIfMatch(seasonId);
          toast("Đã hủy mùa giải.");
        },
      });
    },
    [cancelSeason, clearEditingIfMatch, setConfirmingCancelId, toast],
  );
  const handleAbortCancel = useCallback(() => setConfirmingCancelId(null), [setConfirmingCancelId]);

  return {
    isCancelling: cancelMutation.isPending,
    cancelError: cancelMutation.isError ? cancelMutation.error : null,
    handleConfirmCancel,
    handleAbortCancel,
  };
}

function AdminPageHeader() {
  return (
    <div>
      <h1 className="text-xl font-semibold">Quản trị mùa giải</h1>
      <p className="text-xs text-muted-foreground">
        Tạo, chỉnh sửa, hủy mùa giải sắp diễn ra và quản lý thí sinh tham dự.
      </p>
    </div>
  );
}

function AdminSeasonsContent() {
  const seasonsQuery = useSeasons();
  const [selectedSeasonId, setSelectedSeasonId] = useState<string | null>(null);
  const [confirmingCancelId, setConfirmingCancelId] = useState<string | null>(null);
  const clearConfirmCancel = useCallback(() => setConfirmingCancelId(null), []);
  const editor = useSeasonEditorActions(clearConfirmCancel);
  const cancel = useSeasonCancelAction(editor.clearEditingIfMatch, setConfirmingCancelId);

  const seasons = seasonsQuery.data ?? [];
  const selectedSeason = seasons.find((season) => season.id === selectedSeasonId) ?? null;
  const handleCloseEntries = useCallback(() => setSelectedSeasonId(null), []);

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-5 p-4">
      <AdminPageHeader />
      <SeasonFormPanel
        key={editor.editingSeason ? `edit-${editor.editingSeason.id}` : `create-${String(editor.createResetCount)}`}
        editingSeason={editor.editingSeason}
        isPending={editor.isFormPending}
        apiError={editor.formApiError}
        onSubmitPayload={editor.handleSubmitPayload}
        onCancelEdit={editor.handleCancelEdit}
      />
      {cancel.cancelError !== null && (
        <p role="alert" className="text-sm text-destructive">{messageForError(cancel.cancelError)}</p>
      )}
      {seasonsQuery.isLoading && <p className="text-sm text-muted-foreground">Đang tải danh sách mùa giải…</p>}
      {seasonsQuery.isError && (
        <p role="alert" className="text-sm text-destructive">{messageForError(seasonsQuery.error)}</p>
      )}
      {!seasonsQuery.isLoading && !seasonsQuery.isError && (
        <AdminSeasonsTable
          seasons={seasons}
          selectedSeasonId={selectedSeasonId}
          confirmingCancelId={confirmingCancelId}
          isMutating={editor.isFormPending || cancel.isCancelling}
          onSelectEntries={setSelectedSeasonId}
          onEdit={editor.handleEdit}
          onRequestCancel={setConfirmingCancelId}
          onConfirmCancel={cancel.handleConfirmCancel}
          onAbortCancel={cancel.handleAbortCancel}
        />
      )}
      {selectedSeason !== null && (
        <SeasonEntriesPanel key={selectedSeason.id} season={selectedSeason} onClose={handleCloseEntries} />
      )}
    </main>
  );
}

export function AdminSeasonsPage() {
  const { me } = useMe();
  if (me?.role !== "admin") {
    return (
      <main className="mx-auto max-w-5xl p-4">
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          Không có quyền
        </p>
      </main>
    );
  }
  return <AdminSeasonsContent />;
}
