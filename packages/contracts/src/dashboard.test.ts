import { describe, expect, it } from "vitest";

import {
  DASHBOARD_GRID_COLS,
  DASHBOARD_WIDGET_IDS,
  DEFAULT_DASHBOARD_LAYOUT,
  dashboardLayoutSchema,
  dashboardWidgetIdSchema,
  dashboardWidgetLayoutSchema,
} from "./dashboard.js";

const INVALID_WIDGET_CASES = [
  { id: "account_overview", x: 0, y: 0, w: 0, h: 4 },
  { id: "account_overview", x: 0, y: 0, w: 13, h: 4 },
  { id: "account_overview", x: 0, y: 0, w: 4, h: 0 },
  { id: "account_overview", x: 0, y: 0, w: 4, h: 13 },
  { id: "account_overview", x: -1, y: 0, w: 4, h: 4 },
  { id: "account_overview", x: 12, y: 0, w: 1, h: 4 },
  { id: "account_overview", x: 0, y: -1, w: 4, h: 4 },
  { id: "account_overview", x: 8, y: 0, w: 5, h: 4 },
  { id: "account_overview", x: 0, y: 0, w: 4.5, h: 4 },
];

describe("dashboard contracts", () => {
  it("validates DEFAULT_DASHBOARD_LAYOUT with all 8 widgets inside the 12-col grid", () => {
    const parsed = dashboardLayoutSchema.parse(DEFAULT_DASHBOARD_LAYOUT);
    expect(parsed.widgets).toHaveLength(DASHBOARD_WIDGET_IDS.length);
    const ids = new Set(parsed.widgets.map((widget) => widget.id));
    expect(ids).toEqual(new Set(DASHBOARD_WIDGET_IDS));
    for (const widget of parsed.widgets) {
      expect(widget.x + widget.w).toBeLessThanOrEqual(DASHBOARD_GRID_COLS);
    }
  });

  it("accepts an empty or partial widget layout", () => {
    expect(dashboardLayoutSchema.safeParse({ widgets: [] }).success).toBe(true);
    expect(
      dashboardLayoutSchema.safeParse({
        widgets: [{ id: "account_overview", x: 0, y: 0, w: 6, h: 4 }],
      }).success,
    ).toBe(true);
  });

  it("rejects unknown widget ids", () => {
    expect(dashboardWidgetIdSchema.safeParse("unknown_widget").success).toBe(false);
    expect(
      dashboardLayoutSchema.safeParse({
        widgets: [{ id: "unknown_widget", x: 0, y: 0, w: 4, h: 4 }],
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate widget ids", () => {
    const result = dashboardLayoutSchema.safeParse({
      widgets: [
        { id: "performance", x: 0, y: 0, w: 6, h: 4 },
        { id: "performance", x: 6, y: 0, w: 6, h: 4 },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("rejects invalid width, height, or out-of-bounds coordinates", () => {
    for (const item of INVALID_WIDGET_CASES) {
      expect(dashboardWidgetLayoutSchema.safeParse(item).success).toBe(false);
    }
  });
});
