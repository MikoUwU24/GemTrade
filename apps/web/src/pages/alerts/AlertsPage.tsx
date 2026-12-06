import { alertListSchema, alertSchema, type Alert, type AlertStatus } from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { useApi } from "../../api/context";
import { messageForError } from "../../auth/error-messages";
import { useMe } from "../../auth/use-me";
import { formatVnDateTime } from "../../notifications/notification-text";
import { AlertForm } from "./AlertForm";
import { describeCondition, MODE_LABELS, STATUS_LABELS, TIMEFRAME_LABELS } from "./alert-form";

const ALERTS_QUERY_KEY = ["alerts"] as const;
const ALERTS_PATH = "/alerts";

const STATUS_BADGE_CLASS: Readonly<Record<AlertStatus, string>> = {
  active: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  paused: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  fired: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
  expired: "bg-muted text-muted-foreground",
  instrument_inactive: "bg-destructive/15 text-destructive",
};

interface AlertRowActionsProperties {
  readonly alert: Alert;
  readonly isPending: boolean;
  readonly isConfirmingDelete: boolean;
  readonly onToggleStatus: (alert: Alert) => void;
  readonly onRequestDelete: (id: string) => void;
  readonly onConfirmDelete: (id: string) => void;
  readonly onCancelDelete: () => void;
}

function AlertRowActions({
  alert,
  isPending,
  isConfirmingDelete,
  onToggleStatus,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: AlertRowActionsProperties) {
  const canToggle = alert.status === "active" || alert.status === "paused";
  const handleToggle = useCallback(() => onToggleStatus(alert), [alert, onToggleStatus]);
  const handleRequest = useCallback(() => onRequestDelete(alert.id), [alert.id, onRequestDelete]);
  const handleConfirm = useCallback(() => onConfirmDelete(alert.id), [alert.id, onConfirmDelete]);

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {canToggle && (
        <Button type="button" variant="outline" size="sm" disabled={isPending} onClick={handleToggle}>
          {alert.status === "active" ? "Tạm dừng" : "Tiếp tục"}
        </Button>
      )}
      {isConfirmingDelete ? (
        <>
          <Button type="button" variant="destructive" size="sm" disabled={isPending} onClick={handleConfirm}>
            Xác nhận xóa
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onCancelDelete}>
            Hủy
          </Button>
        </>
      ) : (
        <Button type="button" variant="ghost" size="sm" disabled={isPending} onClick={handleRequest}>
          Xóa
        </Button>
      )}
    </div>
  );
}

interface AlertRowProperties {
  readonly alert: Alert;
  readonly isPending: boolean;
  readonly isConfirmingDelete: boolean;
  readonly onToggleStatus: (alert: Alert) => void;
  readonly onRequestDelete: (id: string) => void;
  readonly onConfirmDelete: (id: string) => void;
  readonly onCancelDelete: () => void;
}

function AlertRow({
  alert,
  isPending,
  isConfirmingDelete,
  onToggleStatus,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: AlertRowProperties) {
  return (
    <li className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/symbol/$symbol" params={{ symbol: alert.symbol }} className="ticker text-base font-semibold hover:underline">
            {alert.symbol}
          </Link>
          <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASS[alert.status]}`}>
            {STATUS_LABELS[alert.status]}
          </span>
          <span className="text-xs text-muted-foreground">
            {TIMEFRAME_LABELS[alert.timeframe]} · {MODE_LABELS[alert.mode]}
          </span>
        </div>
        <p className="text-sm font-medium">{describeCondition(alert.condition)}</p>
        {alert.note && <p className="text-xs text-muted-foreground">{alert.note}</p>}
        <p className="text-xs text-muted-foreground">
          Hết hạn: <span>{formatVnDateTime(alert.expiresAt)}</span>
        </p>
      </div>
      <AlertRowActions
        alert={alert}
        isPending={isPending}
        isConfirmingDelete={isConfirmingDelete}
        onToggleStatus={onToggleStatus}
        onRequestDelete={onRequestDelete}
        onConfirmDelete={onConfirmDelete}
        onCancelDelete={onCancelDelete}
      />
    </li>
  );
}

interface AlertsListProperties {
  readonly alerts: readonly Alert[];
  readonly isPending: boolean;
  readonly confirmingId: string | null;
  readonly onToggleStatus: (alert: Alert) => void;
  readonly onRequestDelete: (id: string) => void;
  readonly onConfirmDelete: (id: string) => void;
  readonly onCancelDelete: () => void;
}

function AlertsList({
  alerts,
  isPending,
  confirmingId,
  onToggleStatus,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: AlertsListProperties) {
  if (alerts.length === 0) {
    return <p className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">Bạn chưa có cảnh báo nào.</p>;
  }
  return (
    <ul className="divide-y rounded-md border bg-panel">
      {alerts.map((alert) => (
        <AlertRow
          key={alert.id}
          alert={alert}
          isPending={isPending}
          isConfirmingDelete={confirmingId === alert.id}
          onToggleStatus={onToggleStatus}
          onRequestDelete={onRequestDelete}
          onConfirmDelete={onConfirmDelete}
          onCancelDelete={onCancelDelete}
        />
      ))}
    </ul>
  );
}

function useAlertsMutations(
  setActionError: (message: string | null) => void,
  setConfirmingId: (id: string | null) => void,
) {
  const api = useApi();
  const queryClient = useQueryClient();

  const toggleMutation = useMutation({
    mutationFn: async (target: Alert) => {
      const nextStatus = target.status === "active" ? "paused" : "active";
      return alertSchema.parse(
        await api.send("PATCH", `${ALERTS_PATH}/${encodeURIComponent(target.id)}`, { body: { status: nextStatus } }),
      );
    },
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ALERTS_QUERY_KEY });
    },
    onError: (error) => setActionError(messageForError(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await api.send("DELETE", `${ALERTS_PATH}/${encodeURIComponent(id)}`);
    },
    onSuccess: () => {
      setActionError(null);
      setConfirmingId(null);
      void queryClient.invalidateQueries({ queryKey: ALERTS_QUERY_KEY });
    },
    onError: (error) => setActionError(messageForError(error)),
  });

  return { toggleMutation, deleteMutation, queryClient };
}

function useAlertsState(isVerified: boolean) {
  const api = useApi();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { toggleMutation, deleteMutation, queryClient } = useAlertsMutations(setActionError, setConfirmingId);

  const alertsQuery = useQuery({
    queryKey: ALERTS_QUERY_KEY,
    queryFn: async () => alertListSchema.parse(await api.send("GET", ALERTS_PATH)).alerts,
    enabled: isVerified,
  });

  const handleCreated = useCallback(() => {
    setActionError(null);
    void queryClient.invalidateQueries({ queryKey: ALERTS_QUERY_KEY });
  }, [queryClient]);
  const handleToggleStatus = useCallback((alert: Alert) => toggleMutation.mutate(alert), [toggleMutation]);
  const handleConfirmDelete = useCallback((id: string) => deleteMutation.mutate(id), [deleteMutation]);
  const handleCancelDelete = useCallback(() => setConfirmingId(null), []);

  return {
    alertsQuery,
    isPending: toggleMutation.isPending || deleteMutation.isPending,
    confirmingId,
    setConfirmingId,
    actionError,
    handleCreated,
    handleToggleStatus,
    handleConfirmDelete,
    handleCancelDelete,
  };
}

interface AlertsPageProperties {
  readonly initialSymbol?: string;
}

export function AlertsPage({ initialSymbol }: AlertsPageProperties) {
  const { me } = useMe();
  const isVerified = me !== null && me.emailVerified;
  const state = useAlertsState(isVerified);

  if (me !== null && !me.emailVerified) {
    return (
      <main className="mx-auto max-w-3xl p-4">
        <p role="status" className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">
          Hãy xác thực email trước khi quản lý cảnh báo.
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4">
      <h1 className="text-2xl font-semibold">Cảnh báo</h1>
      <AlertForm initialSymbol={initialSymbol} onCreated={state.handleCreated} />
      {state.actionError !== null && (
        <p role="alert" className="text-sm text-destructive">
          {state.actionError}
        </p>
      )}
      {state.alertsQuery.isLoading && <p className="text-sm text-muted-foreground">Đang tải danh sách cảnh báo...</p>}
      {state.alertsQuery.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageForError(state.alertsQuery.error)}
        </p>
      )}
      {state.alertsQuery.data && (
        <AlertsList
          alerts={state.alertsQuery.data}
          isPending={state.isPending}
          confirmingId={state.confirmingId}
          onToggleStatus={state.handleToggleStatus}
          onRequestDelete={state.setConfirmingId}
          onConfirmDelete={state.handleConfirmDelete}
          onCancelDelete={state.handleCancelDelete}
        />
      )}
    </main>
  );
}
