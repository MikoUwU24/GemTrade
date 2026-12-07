import { describe, expect, it } from "vitest";

import { problemCodeSchema } from "./market.js";
import {
  SAVED_SCREENS_MAX,
  SCREEN_EXPORT_MAX_ROWS,
  SCREEN_MAX_CONDITIONS,
  SCREEN_PAGE_DEFAULT,
  SCREEN_PAGE_MAX,
  SCREENER_BOOLEAN_FIELDS,
  SCREENER_ENUM_FIELDS,
  SCREENER_NUMERIC_FIELDS,
  SCREENER_PRESETS,
  derivativeScreenQuerySchema,
  savedScreenListSchema,
  savedScreenSchema,
  savedScreenWriteSchema,
  screenConditionSchema,
  screenQuerySchema,
  screenResultSchema,
  screenRowSchema,
  screenerFieldIdSchema,
  screenerFieldInfoSchema,
} from "./screener.js";

const EXPECTED_MAX_CONDITIONS = 10;
const EXPECTED_SAVED_SCREENS_MAX = 20;
const EXPECTED_SAVED_SCREEN_NAME_MAX = 80;
const OVER_MAX_SAVED_SCREEN_NAME = EXPECTED_SAVED_SCREEN_NAME_MAX + 1;
const EXPECTED_PAGE_MAX = 200;
const EXPECTED_PAGE_DEFAULT = 50;
const EXPECTED_EXPORT_MAX_ROWS = 2000;
const EXPECTED_NUMERIC_FIELD_COUNT = 27;
const EXPECTED_COMBINED_CONDITIONS = 4;
const OVER_MAX_CONDITIONS = SCREEN_MAX_CONDITIONS + 1;
const OVER_MAX_IN_VALUES = 51;
const OVER_MAX_IN_VALUE_LENGTH = 101;

describe("screener constants and field catalogs", () => {
  it("exposes BR-83 limits and field groups", () => {
    expect(SCREEN_MAX_CONDITIONS).toBe(EXPECTED_MAX_CONDITIONS);
    expect(SCREEN_PAGE_MAX).toBe(EXPECTED_PAGE_MAX);
    expect(SCREEN_PAGE_DEFAULT).toBe(EXPECTED_PAGE_DEFAULT);
    expect(SCREEN_EXPORT_MAX_ROWS).toBe(EXPECTED_EXPORT_MAX_ROWS);
    expect(SCREENER_NUMERIC_FIELDS).toHaveLength(EXPECTED_NUMERIC_FIELD_COUNT);
    expect(SCREENER_ENUM_FIELDS).toEqual(["exchange", "industry", "company_type", "kind"]);
    expect(SCREENER_BOOLEAN_FIELDS).toEqual(["golden_cross_5d", "macd_cross_up"]);
    expect(screenerFieldIdSchema.safeParse("price_vs_sma200").success).toBe(true);
    expect(screenerFieldIdSchema.safeParse("exchange").success).toBe(true);
    expect(screenerFieldIdSchema.safeParse("golden_cross_5d").success).toBe(true);
    expect(screenerFieldIdSchema.safeParse("unknown_field").success).toBe(false);
  });

  it("includes screener problem codes in problemCodeSchema", () => {
    expect(problemCodeSchema.parse("SCREENER_SNAPSHOT_MISSING")).toBe("SCREENER_SNAPSHOT_MISSING");
    expect(problemCodeSchema.parse("SCREEN_LIMIT_REACHED")).toBe("SCREEN_LIMIT_REACHED");
    expect(problemCodeSchema.parse("SCREEN_NAME_TAKEN")).toBe("SCREEN_NAME_TAKEN");
    expect(problemCodeSchema.parse("SCREEN_QUERY_INVALID")).toBe("SCREEN_QUERY_INVALID");
  });
});

describe("savedScreen schemas", () => {
  it("exposes SAVED_SCREENS_MAX = 20 and validates savedScreenWriteSchema", () => {
    expect(SAVED_SCREENS_MAX).toBe(EXPECTED_SAVED_SCREENS_MAX);

    const parsed = savedScreenWriteSchema.parse({
      name: "  Giá trị VN30  ",
      query: { conditions: [{ field: "pe", op: "lt", value: 12 }] },
    });
    expect(parsed.name).toBe("Giá trị VN30");
    expect(parsed.notifyOnChange).toBe(false);
    expect(parsed.query.limit).toBe(SCREEN_PAGE_DEFAULT);

    expect(
      savedScreenWriteSchema.safeParse({ name: "   ", query: { conditions: [] } }).success,
    ).toBe(false);
    expect(
      savedScreenWriteSchema.safeParse({
        name: "a".repeat(OVER_MAX_SAVED_SCREEN_NAME),
        query: { conditions: [] },
      }).success,
    ).toBe(false);
    expect(
      savedScreenWriteSchema.safeParse({
        name: "Too many",
        query: {
          conditions: Array.from({ length: OVER_MAX_CONDITIONS }, () => ({
            field: "pe",
            op: "lt",
            value: 12,
          })),
        },
      }).success,
    ).toBe(false);
  });

  it("validates savedScreenSchema and savedScreenListSchema", () => {
    const screen = savedScreenSchema.parse({
      id: "0195f76e-1234-7000-8000-000000000001",
      name: "Value picks",
      query: { conditions: [] },
      invalidReason: null,
      notifyOnChange: true,
      createdAt: "2030-04-02T03:00:00.000Z",
      updatedAt: "2030-04-02T03:00:00.000Z",
    });
    expect(screen.notifyOnChange).toBe(true);
    expect(screen.invalidReason).toBeNull();

    const list = savedScreenListSchema.parse({ screens: [screen] });
    expect(list.screens).toHaveLength(1);
  });
});

describe("savedScreenSchema invalid stored query", () => {
  it("accepts query: null with a non-null invalidReason", () => {
    const invalidScreen = savedScreenSchema.parse({
      id: "0195f76e-1234-7000-8000-000000000002",
      name: "Stale screen",
      query: null,
      invalidReason: "conditions.0.field: Invalid option",
      notifyOnChange: false,
      createdAt: "2030-04-02T03:00:00.000Z",
      updatedAt: "2030-04-02T03:00:00.000Z",
    });
    expect(invalidScreen.query).toBeNull();
    expect(invalidScreen.invalidReason).toBe("conditions.0.field: Invalid option");
  });
});

describe("screenConditionSchema", () => {
  it("rejects unknown field id", () => {
    const parsed = screenConditionSchema.safeParse({
      field: "pe; drop",
      op: "gt",
      value: 1,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects op/field kind mismatch", () => {
    expect(
      screenConditionSchema.safeParse({ field: "exchange", op: "gt", value: 1 }).success,
    ).toBe(false);
    expect(
      screenConditionSchema.safeParse({ field: "pe", op: "in", values: ["x"] }).success,
    ).toBe(false);
    expect(
      screenConditionSchema.safeParse({ field: "pe", op: "is", value: true }).success,
    ).toBe(false);
    expect(
      screenConditionSchema.safeParse({ field: "golden_cross_5d", op: "gt", value: 1 }).success,
    ).toBe(false);
  });

  it("rejects between with min > max and accepts min === max", () => {
    expect(
      screenConditionSchema.safeParse({ field: "rsi14", op: "between", min: 70, max: 50 }).success,
    ).toBe(false);
    expect(
      screenConditionSchema.safeParse({ field: "rsi14", op: "between", min: 50, max: 50 }).success,
    ).toBe(true);
  });
});

describe("screenConditionSchema value bounds", () => {
  it("rejects non-finite numeric values and extra properties", () => {
    expect(
      screenConditionSchema.safeParse({ field: "pe", op: "gt", value: Number.NaN }).success,
    ).toBe(false);
    expect(
      screenConditionSchema.safeParse({
        field: "pe",
        op: "between",
        min: 0,
        max: Number.POSITIVE_INFINITY,
      }).success,
    ).toBe(false);
    expect(
      screenConditionSchema.safeParse({ field: "pe", op: "gt", value: 10, extra: true }).success,
    ).toBe(false);
  });

  it("rejects invalid enum 'in' value lists", () => {
    expect(
      screenConditionSchema.safeParse({ field: "exchange", op: "in", values: [] }).success,
    ).toBe(false);
    expect(
      screenConditionSchema.safeParse({
        field: "exchange",
        op: "in",
        values: Array.from({ length: OVER_MAX_IN_VALUES }, (_, index) => `E${String(index)}`),
      }).success,
    ).toBe(false);
    expect(
      screenConditionSchema.safeParse({ field: "exchange", op: "in", values: [""] }).success,
    ).toBe(false);
    expect(
      screenConditionSchema.safeParse({
        field: "exchange",
        op: "in",
        values: ["x".repeat(OVER_MAX_IN_VALUE_LENGTH)],
      }).success,
    ).toBe(false);
  });
});

describe("screenQuerySchema", () => {
  it("rejects 11 conditions with issue path ['conditions']", () => {
    const conditions = Array.from({ length: OVER_MAX_CONDITIONS }, () => ({
      field: "pe",
      op: "lt",
      value: 15,
    }));
    const parsed = screenQuerySchema.safeParse({ conditions });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.path).toEqual(["conditions"]);
    }
  });

  it("applies defaults for sort, limit, offset, and columns and rejects extra keys", () => {
    expect(screenQuerySchema.parse({ conditions: [] })).toEqual({
      conditions: [],
      sort: { field: "market_cap", direction: "desc" },
      columns: [],
      limit: SCREEN_PAGE_DEFAULT,
      offset: 0,
    });
    expect(screenQuerySchema.safeParse({ conditions: [], extra: 1 }).success).toBe(false);
  });

  it("accepts sorting by symbol and valid conditions of all kinds", () => {
    const parsed = screenQuerySchema.parse({
      conditions: [
        { field: "pe", op: "lt", value: 12 },
        { field: "rsi14", op: "between", min: 50, max: 70 },
        { field: "exchange", op: "in", values: ["HOSE", "HNX"] },
        { field: "golden_cross_5d", op: "is", value: true },
      ],
      sort: { field: "symbol", direction: "asc" },
      columns: ["pe", "rsi14", "exchange", "golden_cross_5d"],
      limit: 20,
      offset: 40,
    });
    expect(parsed.conditions).toHaveLength(EXPECTED_COMBINED_CONDITIONS);
    expect(parsed.sort).toEqual({ field: "symbol", direction: "asc" });
  });
});

describe("SCREENER_PRESETS", () => {
  it("presets parse cleanly with unique ids and at most 10 conditions", () => {
    expect(SCREENER_PRESETS.map((preset) => preset.id)).toEqual(["value", "growth", "momentum"]);
    expect(SCREENER_PRESETS.map((preset) => preset.name)).toEqual([
      "Giá trị",
      "Tăng trưởng",
      "Động lượng",
    ]);

    const seenIds = new Set<string>();
    for (const preset of SCREENER_PRESETS) {
      expect(seenIds.has(preset.id)).toBe(false);
      seenIds.add(preset.id);
      const parsed = screenQuerySchema.parse(preset.query);
      expect(parsed.conditions.length).toBeGreaterThan(0);
      expect(parsed.conditions.length).toBeLessThanOrEqual(SCREEN_MAX_CONDITIONS);
    }
  });
});

describe("screen result and field info schemas", () => {
  it("validates screenRowSchema and screenResultSchema", () => {
    const row = screenRowSchema.parse({
      symbol: "FPT",
      exchange: "HOSE",
      kind: "stock",
      companyType: "normal",
      industry: "Technology",
      priceSource: "live",
      values: {
        pe: 18.5,
        exchange: "HOSE",
        golden_cross_5d: true,
        roe: null,
      },
    });
    expect(row.symbol).toBe("FPT");

    const result = screenResultSchema.parse({
      asOf: "2026-12-06",
      total: 1,
      offset: 0,
      limit: 50,
      rows: [row],
    });
    expect(result.rows).toHaveLength(1);
  });

  it("validates screenerFieldInfoSchema with null or specific appliesTo", () => {
    const universal = screenerFieldInfoSchema.parse({
      id: "pe",
      kind: "numeric",
      unit: "ratio",
      group: "fundamental",
      appliesTo: null,
      priceDependent: true,
    });
    expect(universal.appliesTo).toBeNull();

    const normalOnly = screenerFieldInfoSchema.parse({
      id: "gross_margin",
      kind: "numeric",
      unit: "ratio",
      group: "fundamental",
      appliesTo: ["normal"],
      priceDependent: false,
    });
    expect(normalOnly.appliesTo).toEqual(["normal"]);
  });
});

describe("derivativeScreenQuerySchema", () => {
  it("accepts valid cw and future queries and rejects mismatched fields", () => {
    const cw = derivativeScreenQuerySchema.parse({
      kind: "cw",
      underlying: "FPT",
      maturityFrom: "2026-12-10",
      maturityTo: "2027-06-30",
      moneyness: "itm",
    });
    expect(cw.kind).toBe("cw");

    const future = derivativeScreenQuerySchema.parse({
      kind: "future",
      underlying: "VN30",
      maturityFrom: "2026-12-01",
      maturityTo: "2027-03-31",
    });
    expect(future.kind).toBe("future");

    expect(
      derivativeScreenQuerySchema.safeParse({
        kind: "future",
        moneyness: "itm",
      }).success,
    ).toBe(false);

    expect(
      derivativeScreenQuerySchema.safeParse({
        kind: "cw",
        moneyness: "atm",
      }).success,
    ).toBe(false);
  });
});
