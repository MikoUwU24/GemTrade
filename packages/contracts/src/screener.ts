import { z } from "zod";

import { SYMBOL_MAX_LENGTH } from "./markets.js";

export const SCREEN_MAX_CONDITIONS = 10;
export const SCREEN_PAGE_MAX = 200;
export const SCREEN_PAGE_DEFAULT = 50;
export const SCREEN_EXPORT_MAX_ROWS = 2000;
export const SAVED_SCREENS_MAX = 20;

const SAVED_SCREEN_NAME_MAX_LENGTH = 80;
const SCREEN_COLUMNS_MAX = 30;
const SCREEN_IN_VALUES_MIN = 1;
const SCREEN_IN_VALUES_MAX = 50;
const SCREEN_IN_VALUE_MIN_LENGTH = 1;
const SCREEN_IN_VALUE_MAX_LENGTH = 100;
const MIN_LIQUIDITY_VND = 5_000_000_000;

export const SCREENER_NUMERIC_FIELDS = [
  "market_cap",
  "pe",
  "pb",
  "eps_ttm",
  "roe",
  "roa",
  "net_margin",
  "gross_margin",
  "revenue_growth_yoy",
  "profit_growth_yoy",
  "dividend_yield",
  "avg_traded_value_20d",
  "price",
  "rsi14",
  "price_vs_sma20",
  "price_vs_sma50",
  "price_vs_sma200",
  "price_vs_bb_upper",
  "price_vs_bb_lower",
  "vol_ratio_20d",
  "change_1w",
  "change_1m",
  "change_3m",
  "from_high_52w",
  "from_low_52w",
  "macd_cross_up_age",
  "macd_cross_down_age",
] as const;

export const SCREENER_ENUM_FIELDS = ["exchange", "industry", "company_type", "kind"] as const;
export const SCREENER_BOOLEAN_FIELDS = ["golden_cross_5d", "macd_cross_up"] as const;

export const SCREENER_FIELD_IDS = [
  ...SCREENER_NUMERIC_FIELDS,
  ...SCREENER_ENUM_FIELDS,
  ...SCREENER_BOOLEAN_FIELDS,
] as const;

export const NUMERIC_COMPARISON_OPS = ["gt", "gte", "lt", "lte"] as const;
export const SCREEN_SORT_DIRECTIONS = ["asc", "desc"] as const;
export const SCREEN_PRICE_SOURCES = ["live", "eod"] as const;
export const SCREENER_FIELD_KINDS = ["numeric", "enum", "boolean"] as const;
export const SCREENER_FIELD_UNITS = ["ratio", "vnd", "price", "sessions", "index", "none"] as const;
export const SCREENER_FIELD_GROUPS = ["fundamental", "technical", "descriptive"] as const;
export const SCREENER_COMPANY_TYPES = ["normal", "bank", "insurance", "securities"] as const;
export const CW_MONEYNESS_VALUES = ["itm", "otm"] as const;
export const DERIVATIVE_MONEYNESS_VALUES = ["itm", "otm", "atm"] as const;

export const screenerNumericFieldSchema = z
  .enum(SCREENER_NUMERIC_FIELDS)
  .meta({ title: "ScreenerNumericField" });
export const screenerEnumFieldSchema = z
  .enum(SCREENER_ENUM_FIELDS)
  .meta({ title: "ScreenerEnumField" });
export const screenerBooleanFieldSchema = z
  .enum(SCREENER_BOOLEAN_FIELDS)
  .meta({ title: "ScreenerBooleanField" });
export const screenerFieldIdSchema = z
  .enum(SCREENER_FIELD_IDS)
  .meta({ title: "ScreenerFieldId" });

export const numericComparisonConditionSchema = z
  .strictObject({
    field: screenerNumericFieldSchema,
    op: z.enum(NUMERIC_COMPARISON_OPS),
    value: z.number().finite(),
  })
  .meta({ title: "NumericComparisonCondition" });

export const numericBetweenConditionSchema = z
  .strictObject({
    field: screenerNumericFieldSchema,
    op: z.literal("between"),
    min: z.number().finite(),
    max: z.number().finite(),
  })
  .refine(({ min, max }) => min <= max, {
    message: "min must be less than or equal to max",
    path: ["min"],
  })
  .meta({ title: "NumericBetweenCondition" });

export const enumInConditionSchema = z
  .strictObject({
    field: screenerEnumFieldSchema,
    op: z.literal("in"),
    values: z
      .array(z.string().min(SCREEN_IN_VALUE_MIN_LENGTH).max(SCREEN_IN_VALUE_MAX_LENGTH))
      .min(SCREEN_IN_VALUES_MIN)
      .max(SCREEN_IN_VALUES_MAX),
  })
  .meta({ title: "EnumInCondition" });

export const booleanIsConditionSchema = z
  .strictObject({
    field: screenerBooleanFieldSchema,
    op: z.literal("is"),
    value: z.boolean(),
  })
  .meta({ title: "BooleanIsCondition" });

export const screenConditionSchema = z
  .discriminatedUnion("op", [
    numericComparisonConditionSchema,
    numericBetweenConditionSchema,
    enumInConditionSchema,
    booleanIsConditionSchema,
  ])
  .meta({ title: "ScreenCondition" });

export const screenSortFieldSchema = z
  .enum([...SCREENER_FIELD_IDS, "symbol"])
  .meta({ title: "ScreenSortField" });
export const screenSortDirectionSchema = z
  .enum(SCREEN_SORT_DIRECTIONS)
  .meta({ title: "ScreenSortDirection" });

export const screenSortSchema = z
  .strictObject({
    field: screenSortFieldSchema,
    direction: screenSortDirectionSchema,
  })
  .meta({ title: "ScreenSort" });

const DEFAULT_SCREEN_SORT = { field: "market_cap", direction: "desc" } as const;

export const screenQuerySchema = z
  .strictObject({
    conditions: z.array(screenConditionSchema).max(SCREEN_MAX_CONDITIONS),
    sort: screenSortSchema.default(DEFAULT_SCREEN_SORT),
    columns: z.array(screenerFieldIdSchema).max(SCREEN_COLUMNS_MAX).default([]),
    limit: z.int().min(1).max(SCREEN_PAGE_MAX).default(SCREEN_PAGE_DEFAULT),
    offset: z.int().min(0).default(0),
  })
  .meta({ title: "ScreenQuery" });

export const screenPriceSourceSchema = z
  .enum(SCREEN_PRICE_SOURCES)
  .meta({ title: "ScreenPriceSource" });

const screenCellValueSchema = z.union([z.number(), z.string(), z.boolean(), z.null()]);

export const screenRowSchema = z
  .strictObject({
    symbol: z.string(),
    exchange: z.string(),
    kind: z.string(),
    companyType: z.string().nullable(),
    industry: z.string().nullable(),
    priceSource: screenPriceSourceSchema,
    values: z.partialRecord(screenerFieldIdSchema, screenCellValueSchema),
  })
  .meta({ title: "ScreenRow" });

export const screenResultSchema = z
  .strictObject({
    asOf: z.iso.date(),
    total: z.int().min(0),
    offset: z.int().min(0),
    limit: z.int().min(1).max(SCREEN_PAGE_MAX),
    rows: z.array(screenRowSchema),
  })
  .meta({ title: "ScreenResult" });

export const screenerFieldInfoSchema = z
  .strictObject({
    id: screenerFieldIdSchema,
    kind: z.enum(SCREENER_FIELD_KINDS),
    unit: z.enum(SCREENER_FIELD_UNITS),
    group: z.enum(SCREENER_FIELD_GROUPS),
    appliesTo: z.array(z.enum(SCREENER_COMPANY_TYPES)).nullable(),
    priceDependent: z.boolean(),
  })
  .meta({ title: "ScreenerFieldInfo" });

const derivativeSymbolSchema = z.string().min(1).max(SYMBOL_MAX_LENGTH);

export const cwScreenQuerySchema = z
  .strictObject({
    kind: z.literal("cw"),
    underlying: derivativeSymbolSchema.optional(),
    maturityFrom: z.iso.date().optional(),
    maturityTo: z.iso.date().optional(),
    moneyness: z.enum(CW_MONEYNESS_VALUES).optional(),
  })
  .meta({ title: "CwScreenQuery" });

export const futureScreenQuerySchema = z
  .strictObject({
    kind: z.literal("future"),
    underlying: derivativeSymbolSchema.optional(),
    maturityFrom: z.iso.date().optional(),
    maturityTo: z.iso.date().optional(),
  })
  .meta({ title: "FutureScreenQuery" });

export const derivativeScreenQuerySchema = z
  .discriminatedUnion("kind", [cwScreenQuerySchema, futureScreenQuerySchema])
  .meta({ title: "DerivativeScreenQuery" });

export const derivativeMoneynessSchema = z
  .enum(DERIVATIVE_MONEYNESS_VALUES)
  .meta({ title: "DerivativeMoneyness" });

export const derivativeScreenRowSchema = z
  .strictObject({
    symbol: z.string(),
    underlying: z.string(),
    maturityDate: z.iso.date().nullable(),
    exercisePrice: z.number().nullable(),
    conversionRatio: z.number().nullable(),
    underlyingPrice: z.number().nullable(),
    moneyness: derivativeMoneynessSchema.nullable(),
  })
  .meta({ title: "DerivativeScreenRow" });

export const derivativeScreenResultSchema = z
  .strictObject({
    rows: z.array(derivativeScreenRowSchema),
  })
  .meta({ title: "DerivativeScreenResult" });

export const savedScreenWriteSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(SAVED_SCREEN_NAME_MAX_LENGTH),
    query: screenQuerySchema,
    notifyOnChange: z.boolean().default(false),
  })
  .meta({ title: "SavedScreenWrite" });

export const savedScreenSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string().min(1).max(SAVED_SCREEN_NAME_MAX_LENGTH),
    query: screenQuerySchema.nullable(),
    invalidReason: z.string().nullable(),
    notifyOnChange: z.boolean(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ title: "SavedScreen" });

export const savedScreenListSchema = z
  .strictObject({
    screens: z.array(savedScreenSchema),
  })
  .meta({ title: "SavedScreenList" });

export type ScreenerNumericField = z.infer<typeof screenerNumericFieldSchema>;
export type ScreenerEnumField = z.infer<typeof screenerEnumFieldSchema>;
export type ScreenerBooleanField = z.infer<typeof screenerBooleanFieldSchema>;
export type ScreenerFieldId = z.infer<typeof screenerFieldIdSchema>;
export type ScreenCondition = z.infer<typeof screenConditionSchema>;
export type ScreenSort = z.infer<typeof screenSortSchema>;
export type ScreenQuery = z.infer<typeof screenQuerySchema>;
export type ScreenRow = z.infer<typeof screenRowSchema>;
export type ScreenResult = z.infer<typeof screenResultSchema>;
export type ScreenerFieldInfo = z.infer<typeof screenerFieldInfoSchema>;
export type DerivativeScreenQuery = z.infer<typeof derivativeScreenQuerySchema>;
export type DerivativeMoneyness = z.infer<typeof derivativeMoneynessSchema>;
export type DerivativeScreenRow = z.infer<typeof derivativeScreenRowSchema>;
export type DerivativeScreenResult = z.infer<typeof derivativeScreenResultSchema>;
export type SavedScreenWrite = z.infer<typeof savedScreenWriteSchema>;
export type SavedScreen = z.infer<typeof savedScreenSchema>;
export type SavedScreenList = z.infer<typeof savedScreenListSchema>;

export type ScreenerPresetId = "value" | "growth" | "momentum";

export interface ScreenerPreset {
  readonly id: ScreenerPresetId;
  readonly name: string;
  readonly query: ScreenQuery;
}

const buildPresetQuery = (conditions: ScreenCondition[]): ScreenQuery => ({
  conditions,
  sort: { ...DEFAULT_SCREEN_SORT },
  columns: [],
  limit: SCREEN_PAGE_DEFAULT,
  offset: 0,
});

export const SCREENER_PRESETS: readonly ScreenerPreset[] = [
  {
    id: "value",
    name: "Giá trị",
    query: buildPresetQuery([
      { field: "pe", op: "lt", value: 12 },
      { field: "pb", op: "lt", value: 1.5 },
      { field: "roe", op: "gt", value: 0.12 },
      { field: "avg_traded_value_20d", op: "gte", value: MIN_LIQUIDITY_VND },
    ]),
  },
  {
    id: "growth",
    name: "Tăng trưởng",
    query: buildPresetQuery([
      { field: "revenue_growth_yoy", op: "gt", value: 0.15 },
      { field: "profit_growth_yoy", op: "gt", value: 0.2 },
      { field: "roe", op: "gt", value: 0.15 },
      { field: "avg_traded_value_20d", op: "gte", value: MIN_LIQUIDITY_VND },
    ]),
  },
  {
    id: "momentum",
    name: "Động lượng",
    query: buildPresetQuery([
      { field: "price_vs_sma200", op: "gt", value: 0 },
      { field: "rsi14", op: "between", min: 50, max: 70 },
      { field: "change_1m", op: "gt", value: 0.05 },
      { field: "vol_ratio_20d", op: "gte", value: 1.5 },
    ]),
  },
];
