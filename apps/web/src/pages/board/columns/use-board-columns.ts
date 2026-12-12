import { userSettingsSchema, type BoardColumns } from "@gemtrade/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useApi } from "../../../api/context";
import { useMe } from "../../../auth/use-me";
import { USER_SETTINGS_PATH, USER_SETTINGS_QUERY_KEY, useUserSettings } from "../../account/use-user-settings";
import { normalizeColumns, parseStoredColumns, reduceColumns, type ColumnAction } from "./column-settings";

export const BOARD_COLUMNS_STORAGE_KEY = "gemtrade:board-columns";
export const SAVE_DEBOUNCE_MS = 500;

// Storage can be blocked (private mode, policy) or full; the board then keeps defaults or in-memory edits.
function readGuestColumns(): BoardColumns | null {
  try {
    return parseStoredColumns(localStorage.getItem(BOARD_COLUMNS_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeGuestColumns(columns: BoardColumns): void {
  try {
    localStorage.setItem(BOARD_COLUMNS_STORAGE_KEY, JSON.stringify(columns));
  } catch {
    // Not persisted: the edit still applies for this visit.
  }
}

function useSaveColumns() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (boardColumns: BoardColumns) =>
      userSettingsSchema.parse(await api.send("PUT", USER_SETTINGS_PATH, { body: { boardColumns } })),
    onSuccess: (settings) => queryClient.setQueryData(USER_SETTINGS_QUERY_KEY, settings),
  });
}

/** F-28 board columns: verified users keep them in /me/settings (saved 500 ms after the last edit), guests in localStorage. */
export function useBoardColumns() {
  const { me } = useMe();
  const isAccount = me?.emailVerified === true;
  const settings = useUserSettings(isAccount);
  const [guestStored] = useState(readGuestColumns);
  const [edited, setEdited] = useState<BoardColumns | null>(null);
  const save = useSaveColumns();
  const { mutate } = save;
  const stored = isAccount ? (settings.data?.boardColumns ?? null) : guestStored;
  const columns = useMemo(() => normalizeColumns(edited ?? stored), [edited, stored]);
  const dispatch = useCallback((action: ColumnAction) => setEdited(reduceColumns(columns, action)), [columns]);

  useEffect(() => {
    if (edited === null) return undefined;
    if (!isAccount) {
      writeGuestColumns(edited);
      return undefined;
    }
    const timer = setTimeout(() => mutate(edited), SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [edited, isAccount, mutate]);

  return { columns, dispatch, saveError: save.error };
}
