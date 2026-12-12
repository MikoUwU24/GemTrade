import { userSettingsSchema, type BoardColumns } from "@gemtrade/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  return useCallback(
    async (boardColumns: BoardColumns) => {
      const settings = userSettingsSchema.parse(await api.send("PUT", USER_SETTINGS_PATH, { body: { boardColumns } }));
      queryClient.setQueryData(USER_SETTINGS_QUERY_KEY, settings);
    },
    [api, queryClient],
  );
}

/**
 * Saves 500 ms after the last edit; an edit still waiting when the board unmounts (the user clicked
 * a symbol right away) is sent then instead of being dropped.
 */
function useDebouncedSave(edited: BoardColumns | null, isAccount: boolean) {
  const save = useSaveColumns();
  const [saveError, setSaveError] = useState<unknown>(null);
  const pending = useRef<BoardColumns | null>(null);
  const send = useCallback(
    (columns: BoardColumns) => {
      pending.current = null;
      save(columns)
        .then(() => setSaveError(null))
        .catch((error: unknown) => setSaveError(error));
    },
    [save],
  );
  useEffect(() => {
    if (edited === null) return undefined;
    if (!isAccount) {
      writeGuestColumns(edited);
      return undefined;
    }
    pending.current = edited;
    const timer = setTimeout(() => send(edited), SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [edited, isAccount, send]);
  const latestSend = useRef(send);
  useEffect(() => {
    latestSend.current = send;
  }, [send]);
  useEffect(
    () => () => {
      if (pending.current !== null) latestSend.current(pending.current);
    },
    [],
  );
  return saveError;
}

/** F-28 board columns: verified users keep them in /me/settings (saved 500 ms after the last edit), guests in localStorage. */
export function useBoardColumns() {
  const { me } = useMe();
  const isAccount = me?.emailVerified === true;
  const settings = useUserSettings(isAccount);
  const [guestStored] = useState(readGuestColumns);
  const [edited, setEdited] = useState<{ readonly forAccount: boolean; readonly columns: BoardColumns } | null>(null);
  // Edits made as a guest stay with the guest: signing in shows the account's own layout.
  const ownEdit = edited?.forAccount === isAccount ? edited.columns : null;
  const saveError = useDebouncedSave(ownEdit, isAccount);
  const stored = isAccount ? (settings.data?.boardColumns ?? null) : guestStored;
  const columns = useMemo(() => normalizeColumns(ownEdit ?? stored), [ownEdit, stored]);
  // Until the account's layout has loaded, an edit would be made on the defaults and overwrite it.
  const isReady = !isAccount || settings.isSuccess;
  const dispatch = useCallback(
    (action: ColumnAction) => {
      if (isReady) setEdited({ forAccount: isAccount, columns: reduceColumns(columns, action) });
    },
    [columns, isAccount, isReady],
  );
  return { columns, dispatch, isReady, saveError };
}
