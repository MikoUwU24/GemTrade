import {
  journalResponseSchema,
  orderNoteSchema,
  type CSV_EXPORT_KINDS,
  type JournalResponse,
  type OrderNote,
  type OrderNoteBody,
} from "@gemtrade/contracts";
import { useMemo } from "react";

import type { ApiClient, DownloadResult } from "../../api/client";
import { useApi } from "../../api/context";

export type CsvExportKind = (typeof CSV_EXPORT_KINDS)[number];

export interface JournalApi {
  getJournal(accountId: string): Promise<JournalResponse>;
  saveNote(input: { readonly accountId: string; readonly orderId: string; readonly body: OrderNoteBody }): Promise<OrderNote>;
  downloadExport(input: { readonly accountId: string; readonly kind: CsvExportKind }): Promise<DownloadResult>;
}

function accountPath(accountId: string): string {
  return `/accounts/${encodeURIComponent(accountId)}`;
}

export function createJournalApi(client: ApiClient): JournalApi {
  return {
    getJournal: async (accountId) => journalResponseSchema.parse(await client.send("GET", `${accountPath(accountId)}/journal`)),
    saveNote: async ({ accountId, orderId, body }) =>
      orderNoteSchema.parse(await client.send("PUT", `${accountPath(accountId)}/orders/${encodeURIComponent(orderId)}/note`, { body })),
    downloadExport: async ({ accountId, kind }) => {
      if (!client.sendBlob) throw new Error("This API client cannot download files; use the browser client.");
      return client.sendBlob("GET", `${accountPath(accountId)}/exports/${kind}.csv`);
    },
  };
}

export function useJournalApi(): JournalApi {
  const client = useApi();
  return useMemo(() => createJournalApi(client), [client]);
}
