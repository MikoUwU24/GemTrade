import { BACKTEST_DISCLAIMER, type BacktestSpec } from "@gemtrade/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { useMe } from "../../auth/use-me";
import { BacktestForm } from "./BacktestForm";
import { BacktestRunList } from "./BacktestRunList";
import { messageForBacktestError } from "./backtest-form";
import {
  useBacktestRealtimeRefresh,
  useBacktestRuns,
  useBacktestUniverseOptions,
  useCreateBacktest,
} from "./use-backtest";

function useBacktestPageController(isVerified: boolean, userId: string | undefined) {
  const navigate = useNavigate();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const runsQuery = useBacktestRuns(isVerified);
  useBacktestRealtimeRefresh(isVerified ? userId : undefined);
  const { watchlists, validScreens } = useBacktestUniverseOptions(isVerified);
  const createMutation = useCreateBacktest();

  const universeLookup = useMemo(
    () => ({
      watchlists: new Map(watchlists.map((item) => [item.id, item.name])),
      screens: new Map(validScreens.map((item) => [item.id, item.name])),
    }),
    [validScreens, watchlists],
  );

  const handleClearSubmitError = useCallback(() => setSubmitError(null), []);
  const handleSubmit = useCallback(
    (spec: BacktestSpec) => {
      setSubmitError(null);
      createMutation.mutate(spec, {
        onSuccess: (created) => void navigate({ to: "/backtest/$id", params: { id: created.id } }),
        onError: (error) => setSubmitError(messageForBacktestError(error)),
      });
    },
    [createMutation, navigate],
  );

  return {
    runsQuery,
    watchlists,
    validScreens,
    universeLookup,
    isPending: createMutation.isPending,
    submitError,
    handleClearSubmitError,
    handleSubmit,
  };
}

export function BacktestPage() {
  const { me } = useMe();
  const state = useBacktestPageController(me !== null && me.emailVerified, me?.id);

  if (me !== null && !me.emailVerified) {
    return (
      <main className="mx-auto max-w-4xl space-y-4 p-4">
        <p role="status" className="rounded-md border bg-panel p-4 text-sm text-muted-foreground">
          Hãy xác thực email trước khi sử dụng tính năng backtest.
        </p>
        <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">{BACKTEST_DISCLAIMER}</p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Backtest</h1>
        <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">{BACKTEST_DISCLAIMER}</p>
      </div>
      <BacktestForm
        watchlists={state.watchlists}
        validScreens={state.validScreens}
        isPending={state.isPending}
        submitError={state.submitError}
        onClearSubmitError={state.handleClearSubmitError}
        onSubmit={state.handleSubmit}
      />
      <section aria-label="Lịch sử chạy backtest" className="space-y-2">
        <h2 className="text-base font-semibold">Các lần chạy gần đây</h2>
        {state.runsQuery.isLoading && (
          <p className="text-sm text-muted-foreground">Đang tải danh sách backtest...</p>
        )}
        {state.runsQuery.isError && (
          <p role="alert" className="text-sm text-destructive">{messageForBacktestError(state.runsQuery.error)}</p>
        )}
        {state.runsQuery.data && <BacktestRunList runs={state.runsQuery.data} lookup={state.universeLookup} />}
      </section>
    </main>
  );
}
