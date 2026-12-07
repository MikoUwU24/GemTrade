import type {
  ScreenCondition,
  ScreenerFieldId,
  ScreenerFieldInfo,
} from "@gemtrade/contracts";
import { formatNumber } from "../../lib/format-number";

const PERCENT_MULTIPLIER = 100;
const BILLION = 1_000_000_000;
const MILLION = 1_000_000;

export const DEFAULT_VISIBLE_COLUMNS: readonly ScreenerFieldId[] = [
  "price",
  "market_cap",
  "pe",
  "pb",
  "roe",
  "avg_traded_value_20d",
];

const FIELD_LABELS: Readonly<Record<ScreenerFieldId, string>> = {
  market_cap: "Vốn hóa",
  pe: "P/E",
  pb: "P/B",
  eps_ttm: "EPS (TTM)",
  roe: "ROE",
  roa: "ROA",
  net_margin: "Biên LN ròng",
  gross_margin: "Biên LN gộp",
  revenue_growth_yoy: "Tăng trưởng DT",
  profit_growth_yoy: "Tăng trưởng LN",
  dividend_yield: "Tỷ suất cổ tức",
  avg_traded_value_20d: "GTGD TB 20 phiên",
  price: "Giá",
  rsi14: "RSI (14)",
  price_vs_sma20: "Giá / SMA20",
  price_vs_sma50: "Giá / SMA50",
  price_vs_sma200: "Giá / SMA200",
  price_vs_bb_upper: "Giá / BB trên",
  price_vs_bb_lower: "Giá / BB dưới",
  vol_ratio_20d: "Tỷ lệ KL 20 phiên",
  change_1w: "Biến động 1 tuần",
  change_1m: "Biến động 1 tháng",
  change_3m: "Biến động 3 tháng",
  from_high_52w: "So với đỉnh 52 tuần",
  from_low_52w: "So với đáy 52 tuần",
  macd_cross_up_age: "Tuổi cắt lên MACD",
  macd_cross_down_age: "Tuổi cắt xuống MACD",
  exchange: "Sàn",
  industry: "Ngành",
  company_type: "Loại DN",
  kind: "Loại CK",
  golden_cross_5d: "Golden Cross 5 phiên",
  macd_cross_up: "MACD cắt lên",
};

/** Ratio fields stored as decimal fractions (e.g. 0.15 = 15%) and formatted as percentages. */
const PERCENT_FIELDS: ReadonlySet<ScreenerFieldId> = new Set([
  "roe",
  "roa",
  "net_margin",
  "gross_margin",
  "revenue_growth_yoy",
  "profit_growth_yoy",
  "dividend_yield",
  "price_vs_sma20",
  "price_vs_sma50",
  "price_vs_sma200",
  "price_vs_bb_upper",
  "price_vs_bb_lower",
  "change_1w",
  "change_1m",
  "change_3m",
  "from_high_52w",
  "from_low_52w",
]);

export type ScreenOperator = ScreenCondition["op"];

const NUMERIC_OPERATORS: readonly ScreenOperator[] = ["gt", "gte", "lt", "lte", "between"];
const ENUM_OPERATORS: readonly ScreenOperator[] = ["in"];
const BOOLEAN_OPERATORS: readonly ScreenOperator[] = ["is"];

export function operatorsForKind(kind: ScreenerFieldInfo["kind"]): readonly ScreenOperator[] {
  switch (kind) {
    case "numeric":
      return NUMERIC_OPERATORS;
    case "enum":
      return ENUM_OPERATORS;
    case "boolean":
      return BOOLEAN_OPERATORS;
  }
}

export const OPERATOR_LABELS: Readonly<Record<ScreenOperator, string>> = {
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  between: "Trong khoảng",
  in: "Thuộc danh sách",
  is: "Là",
};

const STRING_VALUE_LABELS: Readonly<Record<string, string>> = {
  normal: "Doanh nghiệp",
  bank: "Ngân hàng",
  insurance: "Bảo hiểm",
  securities: "Chứng khoán",
  stock: "Cổ phiếu",
  etf: "ETF",
};

export const ENUM_VALUE_SUGGESTIONS: Readonly<Partial<Record<ScreenerFieldId, readonly string[]>>> = {
  exchange: ["HOSE", "HNX", "UPCOM"],
  company_type: ["normal", "bank", "insurance", "securities"],
  kind: ["stock", "etf"],
};

export function fieldLabel(id: ScreenerFieldId): string {
  return FIELD_LABELS[id] ?? id;
}

function isPercentField(id: ScreenerFieldId): boolean {
  return PERCENT_FIELDS.has(id);
}

function formatVndCompact(value: number): string {
  const absolute = Math.abs(value);
  if (absolute >= BILLION) return `${formatNumber(value / BILLION)} tỷ`;
  if (absolute >= MILLION) return `${formatNumber(value / MILLION)} tr`;
  return `${formatNumber(value)} đ`;
}

export function formatScreenerCell(
  field: ScreenerFieldInfo | undefined,
  value: number | string | boolean | null | undefined,
): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Có" : "Không";
  if (typeof value === "string") return STRING_VALUE_LABELS[value] ?? value;
  if (!field) return formatNumber(value);
  if (isPercentField(field.id)) return `${formatNumber(value * PERCENT_MULTIPLIER)}%`;
  if (field.unit === "vnd") return formatVndCompact(value);
  if (field.unit === "sessions") return `${formatNumber(value)} phiên`;
  return formatNumber(value);
}

const SIGNED_GROUPED = /^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/;
const SIGNED_COMMA_DECIMAL = /^-?\d+,\d+$/;

/** Parses vi-VN numbers ("1.000,5" -> 1000.5, "15,5" -> 15.5) as well as standard JS decimals ("15.5"). */
export function parseViNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  let normalized = trimmed;
  if (SIGNED_GROUPED.test(trimmed)) {
    normalized = trimmed.replaceAll(".", "").replace(",", ".");
  } else if (SIGNED_COMMA_DECIMAL.test(trimmed)) {
    normalized = trimmed.replace(",", ".");
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function defaultConditionForField(field: ScreenerFieldInfo): ScreenCondition {
  if (field.kind === "enum") {
    const suggestions = ENUM_VALUE_SUGGESTIONS[field.id];
    const defaultValue = suggestions?.[0] ?? "HOSE";
    return {
      field: field.id as Extract<ScreenCondition, { op: "in" }>["field"],
      op: "in",
      values: [defaultValue],
    };
  }
  if (field.kind === "boolean") {
    return {
      field: field.id as Extract<ScreenCondition, { op: "is" }>["field"],
      op: "is",
      value: true,
    };
  }
  return {
    field: field.id as Extract<ScreenCondition, { op: "gt" }>["field"],
    op: "gt",
    value: 0,
  };
}
