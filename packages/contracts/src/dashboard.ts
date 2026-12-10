import { z } from "zod";

export const DASHBOARD_GRID_COLS = 12;
export const DASHBOARD_MAX_WIDGET_HEIGHT = 12;

const DASHBOARD_MIN_COORD = 0;
const DASHBOARD_MAX_X = DASHBOARD_GRID_COLS - 1;
const DASHBOARD_MIN_SPAN = 1;

const COL_SPAN_THIRD = 4;
const COL_SPAN_TWO_THIRDS = 8;
const ROW_HEIGHT_DEFAULT = 4;
const ROW_0 = 0;
const ROW_1 = ROW_HEIGHT_DEFAULT;
const ROW_2 = 8;
const ROW_3 = 12;
const COL_0 = 0;
const COL_1 = COL_SPAN_THIRD;
const COL_2 = COL_SPAN_TWO_THIRDS;

export const DASHBOARD_WIDGET_IDS = [
  "account_overview",
  "performance",
  "allocation",
  "watchlist_mini",
  "recent_alerts",
  "market_indices",
  "top_movers",
  "screen_watch",
  "news",
] as const;

export const dashboardWidgetIdSchema = z.enum(DASHBOARD_WIDGET_IDS);

export const dashboardWidgetLayoutSchema = z
  .object({
    id: dashboardWidgetIdSchema,
    x: z.number().int().min(DASHBOARD_MIN_COORD).max(DASHBOARD_MAX_X),
    y: z.number().int().min(DASHBOARD_MIN_COORD),
    w: z.number().int().min(DASHBOARD_MIN_SPAN).max(DASHBOARD_GRID_COLS),
    h: z.number().int().min(DASHBOARD_MIN_SPAN).max(DASHBOARD_MAX_WIDGET_HEIGHT),
  })
  .refine((widget) => widget.x + widget.w <= DASHBOARD_GRID_COLS, {
    message: `Widget right edge (x + w) must not exceed ${DASHBOARD_GRID_COLS} columns`,
    path: ["w"],
  });

export const dashboardLayoutSchema = z
  .object({
    widgets: z.array(dashboardWidgetLayoutSchema),
  })
  .superRefine((layout, context) => {
    const seen = new Set<DashboardWidgetId>();
    for (const [index, widget] of layout.widgets.entries()) {
      if (seen.has(widget.id)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate widget id: ${widget.id}`,
          path: ["widgets", index, "id"],
        });
      }
      seen.add(widget.id);
    }
  });

export type DashboardWidgetId = z.infer<typeof dashboardWidgetIdSchema>;
export type DashboardWidgetLayout = z.infer<typeof dashboardWidgetLayoutSchema>;
export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>;

export const DEFAULT_DASHBOARD_LAYOUT: DashboardLayout = {
  widgets: [
    { id: "account_overview", x: COL_0, y: ROW_0, w: COL_SPAN_THIRD, h: ROW_HEIGHT_DEFAULT },
    { id: "performance", x: COL_1, y: ROW_0, w: COL_SPAN_TWO_THIRDS, h: ROW_HEIGHT_DEFAULT },
    { id: "allocation", x: COL_0, y: ROW_1, w: COL_SPAN_THIRD, h: ROW_HEIGHT_DEFAULT },
    { id: "watchlist_mini", x: COL_1, y: ROW_1, w: COL_SPAN_THIRD, h: ROW_HEIGHT_DEFAULT },
    { id: "recent_alerts", x: COL_2, y: ROW_1, w: COL_SPAN_THIRD, h: ROW_HEIGHT_DEFAULT },
    { id: "market_indices", x: COL_0, y: ROW_2, w: COL_SPAN_THIRD, h: ROW_HEIGHT_DEFAULT },
    { id: "top_movers", x: COL_1, y: ROW_2, w: COL_SPAN_THIRD, h: ROW_HEIGHT_DEFAULT },
    { id: "screen_watch", x: COL_2, y: ROW_2, w: COL_SPAN_THIRD, h: ROW_HEIGHT_DEFAULT },
    { id: "news", x: COL_0, y: ROW_3, w: COL_SPAN_TWO_THIRDS, h: ROW_HEIGHT_DEFAULT },
  ],
};
