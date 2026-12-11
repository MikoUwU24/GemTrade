import type { OrderNoteBody } from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { type CsvExportKind, useJournalApi } from "./journal-api";

const JOURNAL_ROOT = ["journal"] as const;

function journalKey(accountId: string) {
  return [...JOURNAL_ROOT, accountId] as const;
}

export function useJournal(accountId: string | undefined) {
  const api = useJournalApi();
  return useQuery({
    queryKey: journalKey(accountId ?? ""),
    queryFn: () => api.getJournal(accountId!),
    enabled: accountId !== undefined,
  });
}

export function useSaveNote(accountId: string) {
  const api = useJournalApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { readonly orderId: string; readonly body: OrderNoteBody }) => api.saveNote({ accountId, ...input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: journalKey(accountId) }),
  });
}

export function useCsvExport(accountId: string) {
  const api = useJournalApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (kind: CsvExportKind) => api.downloadExport({ accountId, kind }),
    // A refused download still refreshes the counter the server owns.
    onSettled: () => queryClient.invalidateQueries({ queryKey: journalKey(accountId) }),
  });
}
