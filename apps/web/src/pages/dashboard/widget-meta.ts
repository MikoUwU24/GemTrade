import {
  DASHBOARD_GRID_COLS,
  DASHBOARD_MAX_WIDGET_HEIGHT,
  DASHBOARD_WIDGET_IDS,
  type DashboardLayout,
  type DashboardWidgetId,
  type DashboardWidgetLayout,
} from "@gemtrade/contracts";
import type { Layout, LayoutItem } from "react-grid-layout";

export interface WidgetMeta {
  readonly id: DashboardWidgetId;
  readonly title: string;
  readonly defaultW: number;
  readonly defaultH: number;
  readonly minW: number;
  readonly minH: number;
}

const THIRD_COLS = 4;
const TWO_THIRDS_COLS = 8;
const MIN_WIDGET_W = 3;
const MIN_PERF_W = 4;
const DEFAULT_H = 4;
const MIN_WIDGET_H = 3;

export const WIDGET_META: Readonly<Record<DashboardWidgetId, WidgetMeta>> = {
  account_overview: {
    id: "account_overview",
    title: "Tổng quan tài khoản",
    defaultW: THIRD_COLS,
    defaultH: DEFAULT_H,
    minW: MIN_WIDGET_W,
    minH: MIN_WIDGET_H,
  },
  performance: {
    id: "performance",
    title: "Hiệu suất đầu tư",
    defaultW: TWO_THIRDS_COLS,
    defaultH: DEFAULT_H,
    minW: MIN_PERF_W,
    minH: MIN_WIDGET_H,
  },
  allocation: {
    id: "allocation",
    title: "Phân bổ ngành",
    defaultW: THIRD_COLS,
    defaultH: DEFAULT_H,
    minW: MIN_WIDGET_W,
    minH: MIN_WIDGET_H,
  },
  watchlist_mini: {
    id: "watchlist_mini",
    title: "Danh sách theo dõi",
    defaultW: THIRD_COLS,
    defaultH: DEFAULT_H,
    minW: MIN_WIDGET_W,
    minH: MIN_WIDGET_H,
  },
  recent_alerts: {
    id: "recent_alerts",
    title: "Cảnh báo gần đây",
    defaultW: THIRD_COLS,
    defaultH: DEFAULT_H,
    minW: MIN_WIDGET_W,
    minH: MIN_WIDGET_H,
  },
  market_indices: {
    id: "market_indices",
    title: "Chỉ số thị trường",
    defaultW: THIRD_COLS,
    defaultH: DEFAULT_H,
    minW: MIN_WIDGET_W,
    minH: MIN_WIDGET_H,
  },
  top_movers: {
    id: "top_movers",
    title: "Cổ phiếu nổi bật",
    defaultW: THIRD_COLS,
    defaultH: DEFAULT_H,
    minW: MIN_WIDGET_W,
    minH: MIN_WIDGET_H,
  },
  screen_watch: {
    id: "screen_watch",
    title: "Bộ lọc theo dõi",
    defaultW: THIRD_COLS,
    defaultH: DEFAULT_H,
    minW: MIN_WIDGET_W,
    minH: MIN_WIDGET_H,
  },
  news: {
    id: "news",
    title: "Tin tức",
    defaultW: TWO_THIRDS_COLS,
    defaultH: DEFAULT_H,
    minW: MIN_WIDGET_W,
    minH: MIN_WIDGET_H,
  },
};

const WIDGET_ID_SET: ReadonlySet<string> = new Set(DASHBOARD_WIDGET_IDS);

function isWidgetId(value: string): value is DashboardWidgetId {
  return WIDGET_ID_SET.has(value);
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function toGridLayout(layout: DashboardLayout): LayoutItem[] {
  return layout.widgets.map((widget) => {
    const meta = WIDGET_META[widget.id];
    return {
      i: widget.id,
      x: widget.x,
      y: widget.y,
      w: widget.w,
      h: widget.h,
      minW: meta.minW,
      minH: meta.minH,
      maxW: DASHBOARD_GRID_COLS,
      maxH: DASHBOARD_MAX_WIDGET_HEIGHT,
    };
  });
}

export function fromGridLayout(items: Layout): DashboardLayout {
  const widgets: DashboardWidgetLayout[] = [];
  for (const item of items) {
    if (!isWidgetId(item.i)) continue;
    const x = clampInt(item.x, 0, DASHBOARD_GRID_COLS - 1);
    const w = clampInt(item.w, 1, DASHBOARD_GRID_COLS - x);
    const y = Math.max(0, Math.round(item.y));
    const h = clampInt(item.h, 1, DASHBOARD_MAX_WIDGET_HEIGHT);
    widgets.push({ id: item.i, x, y, w, h });
  }
  return { widgets };
}

export function removeWidgetFromLayout(layout: DashboardLayout, id: DashboardWidgetId): DashboardLayout {
  return { widgets: layout.widgets.filter((widget) => widget.id !== id) };
}

export function addWidgetToLayout(layout: DashboardLayout, id: DashboardWidgetId): DashboardLayout {
  if (layout.widgets.some((widget) => widget.id === id)) return layout;
  const meta = WIDGET_META[id];
  const nextY = layout.widgets.reduce((maxY, widget) => Math.max(maxY, widget.y + widget.h), 0);
  return {
    widgets: [...layout.widgets, { id, x: 0, y: nextY, w: meta.defaultW, h: meta.defaultH }],
  };
}
