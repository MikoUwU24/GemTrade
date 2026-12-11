import { DEFAULT_CHART_LAYOUT, type ChartLayout, type ChartLayoutResponse } from "@gemtrade/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useReducer } from "react";

import { ApiError } from "../../../api/client";
import { useApi } from "../../../api/context";
import { messageForError } from "../../../auth/error-messages";
import { ME_QUERY_KEY, useMe } from "../../../auth/use-me";
import { useToast } from "../../../components/Toaster";
import { useRealtime } from "../../../realtime/RealtimeProvider";
import { fetchChartLayout, putChartLayout } from "./layout-api";
import { readGuestLayout, removeGuestLayout, writeGuestLayout } from "./layout-storage";

const DEBOUNCE_MS = 500;
const NO_ADJUSTMENTS: ChartLayoutResponse["adjustedSince"] = {};
export type LayoutUpdate = (change: (previous: ChartLayout) => ChartLayout) => void;

type Status = "idle" | "saving" | "conflict-reloaded";
interface DraftState {
  draft: ChartLayout | null;
  timer?: ReturnType<typeof setTimeout>;
  version: number | null;
  status: Status;
  writing: boolean;
  disposed: boolean;
  migrationStarted: boolean;
  refreshVersion: number;
}

function makeDraft(): DraftState {
  return { draft: null, version: null, status: "idle", writing: false, disposed: false, migrationStarted: false, refreshVersion: 0 };
}

function handleWriteError(error: unknown, apply: (response: ChartLayoutResponse | null) => void, toast: (message: string) => void): Status {
  if (error instanceof ApiError && error.code === "CHART_LAYOUT_VERSION_CONFLICT") {
    apply(error.current ?? null);
    toast("Đã cập nhật từ thiết bị khác");
    return "conflict-reloaded";
  }
  toast(messageForError(error));
  return "idle";
}

// eslint-disable-next-line max-lines-per-function -- The timer and WebSocket subscription share the same per-symbol draft and revision.
export function useChartLayout(symbol: string) {
  const { me } = useMe();
  const userId = me?.id;
  const api = useApi();
  const toast = useToast();
  const { client } = useRealtime();
  const queryClient = useQueryClient();
  const key = useMemo(() => ["chart-layout", symbol, userId] as const, [symbol, userId]);
  const state = useMemo(makeDraft, [key]);
  const guestLayout = useMemo(() => readGuestLayout(symbol), [symbol, userId]);
  const [, redraw] = useReducer((step: number) => step + 1, 0);
  const query = useQuery({
    queryKey: key, queryFn: () => fetchChartLayout(api, symbol, userId!), enabled: Boolean(userId),
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });

  // eslint-disable-next-line complexity -- This write coordinates an in-flight request, a newer draft and a deferred server refresh.
  const flush = useCallback(async function save() {
    const snapshot = state.draft;
    if (!snapshot || state.writing || !userId) return;
    state.writing = true;
    const apply = (response: ChartLayoutResponse | null) => {
      state.version = response?.version ?? null;
      queryClient.setQueryData(key, response);
    };
    let saved = false;
    try {
      const response = await putChartLayout(api, symbol, { layout: snapshot, version: state.version, userId });
      apply(response);
      if (snapshot === state.draft) state.draft = null;
      if (snapshot === guestLayout && state.migrationStarted && JSON.stringify(readGuestLayout(symbol)) === JSON.stringify(snapshot)) {
        removeGuestLayout(symbol);
      }
      state.status = state.draft ? "saving" : "idle";
      saved = true;
    } catch (error) {
      if (state.disposed) return;
      state.status = handleWriteError(error, apply, toast);
      if (state.status === "conflict-reloaded") state.draft = null;
      if (error instanceof ApiError && error.code === "FORBIDDEN") {
        state.draft = null;
        void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
      }
    } finally {
      state.writing = false;
      if (saved && state.draft && !state.timer) void save();
      if (!state.disposed) {
        if (!state.draft && state.refreshVersion > (state.version ?? 0)) void queryClient.invalidateQueries({ queryKey: key });
        redraw();
      }
    }
  }, [api, guestLayout, key, queryClient, state, symbol, toast, userId]);

  const update = useCallback<LayoutUpdate>((change) => {
    const server = queryClient.getQueryData<ChartLayoutResponse | null>(key);
    if (userId && server === undefined) return;
    const previous = state.draft ?? (userId ? server?.layout : guestLayout) ?? DEFAULT_CHART_LAYOUT;
    const next = change(previous);
    if (next === previous) return;
    if (!state.draft) state.version = server?.version ?? null;
    state.draft = next;
    if (userId) {
      clearTimeout(state.timer);
      state.status = "saving";
      state.timer = setTimeout(() => { state.timer = undefined; void flush(); }, DEBOUNCE_MS);
    } else {
      writeGuestLayout(symbol, next);
    }
    redraw();
  }, [flush, guestLayout, key, queryClient, state, symbol, userId]);

  useEffect(() => {
    state.disposed = false;
    const guard = (event: BeforeUnloadEvent) => {
      if (userId && state.draft) event.preventDefault();
    };
    window.addEventListener("beforeunload", guard);
    return () => {
      window.removeEventListener("beforeunload", guard);
      state.disposed = true;
      if (state.timer !== undefined) {
        clearTimeout(state.timer);
        state.timer = undefined;
        void flush();
      }
    };
  }, [flush, state, userId]);

  useEffect(() => {
    if (!userId || query.data !== null || !guestLayout || state.migrationStarted) return;
    state.migrationStarted = true;
    state.draft = guestLayout;
    state.status = "saving";
    void flush();
  }, [flush, guestLayout, query.data, state, userId]);

  useEffect(() => {
    if (!client || !userId) return;
    const channel = client.subscribe([`user:${userId}`]);
    const refresh = () => { void queryClient.invalidateQueries({ queryKey: key }); };
    const event = client.onEvent("chart_layout_changed", (id, version) => {
      if (id !== symbol) return;
      const cached = queryClient.getQueryData<ChartLayoutResponse | null>(key);
      const current = cached?.version ?? 0;
      if (version !== undefined && version <= current) return;
      if (state.draft || cached === undefined) state.refreshVersion = Math.max(state.refreshVersion, version ?? current + 1);
      else refresh();
    });
    const reconnect = client.onReconnect(() => { if (!state.draft) refresh(); });
    return () => { channel(); event(); reconnect(); };
  }, [client, key, queryClient, state, symbol, userId]);

  useEffect(() => {
    if (query.data === undefined || state.draft || state.refreshVersion === 0) return;
    const requested = state.refreshVersion;
    state.refreshVersion = 0;
    if ((query.data?.version ?? 0) < requested) void queryClient.invalidateQueries({ queryKey: key });
  }, [key, query.data, queryClient, state]);

  return {
    layout: state.draft ?? (userId ? query.data?.layout : guestLayout) ?? DEFAULT_CHART_LAYOUT,
    adjustedSince: query.data?.adjustedSince ?? NO_ADJUSTMENTS,
    status: state.status,
    ready: !userId || query.data !== undefined,
    loadFailed: query.isError && query.data === undefined,
    retry: query.refetch,
    update,
  };
}
