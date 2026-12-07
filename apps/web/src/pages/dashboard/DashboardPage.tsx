import {
  DASHBOARD_GRID_COLS,
  DEFAULT_DASHBOARD_LAYOUT,
  type DashboardLayout,
  type DashboardWidgetId,
} from "@gemtrade/contracts";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { GridLayout, useContainerWidth, type Layout } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import { messageForError } from "../../auth/error-messages";
import { DashboardToolbar } from "./DashboardToolbar";
import { useDashboardLayout, useSaveDashboardLayout } from "./use-dashboard";
import {
  addWidgetToLayout,
  fromGridLayout,
  removeWidgetFromLayout,
  toGridLayout,
} from "./widget-meta";
import { WidgetCard } from "./WidgetCard";
import { AccountOverviewWidget } from "./widgets/AccountOverviewWidget";
import { AllocationWidget } from "./widgets/AllocationWidget";
import { MarketIndicesWidget } from "./widgets/MarketIndicesWidget";
import { PerformanceWidget } from "./widgets/PerformanceWidget";
import { RecentAlertsWidget } from "./widgets/RecentAlertsWidget";
import { ScreenWatchWidget } from "./widgets/ScreenWatchWidget";
import { TopMoversWidget } from "./widgets/TopMoversWidget";
import { WatchlistMiniWidget } from "./widgets/WatchlistMiniWidget";

const INITIAL_GRID_WIDTH = 1200;
const ROW_HEIGHT_PX = 76;
const GRID_GAP_PX = 12;
const GRID_MARGIN: readonly [number, number] = [GRID_GAP_PX, GRID_GAP_PX];
const GRID_PADDING: readonly [number, number] = [0, 0];

function renderWidgetContent(id: DashboardWidgetId): ReactElement {
  switch (id) {
    case "account_overview":
      return <AccountOverviewWidget />;
    case "performance":
      return <PerformanceWidget />;
    case "allocation":
      return <AllocationWidget />;
    case "watchlist_mini":
      return <WatchlistMiniWidget />;
    case "recent_alerts":
      return <RecentAlertsWidget />;
    case "market_indices":
      return <MarketIndicesWidget />;
    case "top_movers":
      return <TopMoversWidget />;
    case "screen_watch":
      return <ScreenWatchWidget />;
  }
}

function useDashboardEditor(savedLayout: DashboardLayout) {
  const saveMutation = useSaveDashboardLayout();
  const [draftLayout, setDraftLayout] = useState<DashboardLayout | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const isEditing = draftLayout !== null;

  const startEdit = useCallback(() => {
    setSaveError(null);
    setDraftLayout(savedLayout);
  }, [savedLayout]);
  const cancelEdit = useCallback(() => {
    setSaveError(null);
    setDraftLayout(null);
  }, []);
  const resetDefault = useCallback(() => setDraftLayout(DEFAULT_DASHBOARD_LAYOUT), []);
  const removeWidget = useCallback(
    (id: DashboardWidgetId) => setDraftLayout((current) => (current ? removeWidgetFromLayout(current, id) : current)),
    [],
  );
  const addWidget = useCallback(
    (id: DashboardWidgetId) => setDraftLayout((current) => (current ? addWidgetToLayout(current, id) : current)),
    [],
  );
  const changeLayout = useCallback(
    (next: Layout) => {
      if (isEditing) setDraftLayout(fromGridLayout(next));
    },
    [isEditing],
  );
  const saveEdit = useCallback(() => {
    if (!draftLayout) return;
    setSaveError(null);
    saveMutation.mutate(draftLayout, {
      onSuccess: () => setDraftLayout(null),
      onError: (error) => setSaveError(messageForError(error)),
    });
  }, [draftLayout, saveMutation]);

  return {
    isEditing, isSaving: saveMutation.isPending, activeLayout: draftLayout ?? savedLayout, saveError,
    startEdit, cancelEdit, resetDefault, removeWidget, addWidget, changeLayout, saveEdit,
  };
}

function DashboardGrid({
  layout,
  isEditing,
  onLayoutChange,
  onRemoveWidget,
}: {
  readonly layout: DashboardLayout;
  readonly isEditing: boolean;
  readonly onLayoutChange: (next: Layout) => void;
  readonly onRemoveWidget: (id: DashboardWidgetId) => void;
}) {
  const { width, containerRef } = useContainerWidth({ initialWidth: INITIAL_GRID_WIDTH });
  const gridLayout = useMemo(() => toGridLayout(layout), [layout]);

  if (layout.widgets.length === 0) {
    return (
      <div className="panel p-8 text-center text-sm text-muted-foreground">
        Chưa có widget nào trên bảng điều khiển. Bấm &quot;Sửa bố cục&quot; để thêm widget.
      </div>
    );
  }
  return (
    <div ref={containerRef} className="w-full">
      <GridLayout
        width={width}
        layout={gridLayout}
        gridConfig={{ cols: DASHBOARD_GRID_COLS, rowHeight: ROW_HEIGHT_PX, margin: GRID_MARGIN, containerPadding: GRID_PADDING }}
        dragConfig={{ enabled: isEditing, handle: ".widget-drag-handle" }}
        resizeConfig={{ enabled: isEditing }}
        onLayoutChange={onLayoutChange}
      >
        {layout.widgets.map((widget) => (
          <div key={widget.id}>
            <WidgetCard widgetId={widget.id} isEditing={isEditing} onRemove={onRemoveWidget}>
              {renderWidgetContent(widget.id)}
            </WidgetCard>
          </div>
        ))}
      </GridLayout>
    </div>
  );
}

export function DashboardPage() {
  const layoutQuery = useDashboardLayout(true);
  const editor = useDashboardEditor(layoutQuery.data ?? DEFAULT_DASHBOARD_LAYOUT);
  const activeWidgetIds = useMemo(
    () => new Set(editor.activeLayout.widgets.map((widget) => widget.id)),
    [editor.activeLayout],
  );

  return (
    <main className="flex flex-col gap-3 p-3">
      <DashboardToolbar
        isEditing={editor.isEditing}
        isSaving={editor.isSaving}
        activeWidgetIds={activeWidgetIds}
        onStartEdit={editor.startEdit}
        onCancelEdit={editor.cancelEdit}
        onSaveEdit={editor.saveEdit}
        onResetDefault={editor.resetDefault}
        onAddWidget={editor.addWidget}
        onRemoveWidget={editor.removeWidget}
      />
      {editor.saveError && (
        <p role="alert" className="rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {editor.saveError}
        </p>
      )}
      <DashboardGrid
        layout={editor.activeLayout}
        isEditing={editor.isEditing}
        onLayoutChange={editor.changeLayout}
        onRemoveWidget={editor.removeWidget}
      />
    </main>
  );
}
