import {
  SCREENER_FIELD_IDS,
  type ScreenerFieldId,
  type ScreenerFieldInfo,
} from "@gemtrade/contracts";
import { type RawBuilder, sql } from "kysely";

export interface FieldDefinition {
  readonly expression: RawBuilder<unknown>;
  readonly info: ScreenerFieldInfo;
}

const KIND_NUMERIC = "numeric" as const;
const KIND_ENUM = "enum" as const;
const KIND_BOOLEAN = "boolean" as const;

const GROUP_FUNDAMENTAL = "fundamental" as const;
const GROUP_TECHNICAL = "technical" as const;
const GROUP_DESCRIPTIVE = "descriptive" as const;

const UNIT_RATIO = "ratio" as const;
const UNIT_VND = "vnd" as const;
const UNIT_PRICE = "price" as const;
const UNIT_SESSIONS = "sessions" as const;
const UNIT_INDEX = "index" as const;
const UNIT_NONE = "none" as const;

const PRICE_USED = sql.ref("live.price_used");
const ISSUE_SHARES = sql.ref("live.issue_shares");
const EPS_TTM = sql.ref("live.eps_ttm");
const EQUITY = sql.ref("live.equity");
const DIVIDEND_TTM_PER_SHARE = sql.ref("live.dividend_ttm_per_share");

function liveColumn(column: string): RawBuilder<unknown> {
  return sql.ref(`live.${column}`);
}

function relativeChange(baseColumn: string): RawBuilder<unknown> {
  const base = liveColumn(baseColumn);
  return sql`CASE WHEN ${PRICE_USED} IS NOT NULL AND ${base} IS NOT NULL AND ${base} > 0 THEN (${PRICE_USED} - ${base}) / ${base} END`;
}

export const SCREENER_FIELDS: Readonly<Record<ScreenerFieldId, FieldDefinition>> = {
  market_cap: {
    expression: sql`CASE WHEN ${PRICE_USED} IS NOT NULL AND ${ISSUE_SHARES} IS NOT NULL AND ${ISSUE_SHARES} > 0 THEN ${PRICE_USED} * ${ISSUE_SHARES}::numeric END`,
    info: {
      id: "market_cap",
      kind: KIND_NUMERIC,
      unit: UNIT_VND,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  pe: {
    expression: sql`CASE WHEN ${PRICE_USED} IS NOT NULL AND ${EPS_TTM} IS NOT NULL AND ${EPS_TTM} > 0 THEN ${PRICE_USED} / ${EPS_TTM} END`,
    info: {
      id: "pe",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  pb: {
    expression: sql`CASE WHEN ${PRICE_USED} IS NOT NULL AND ${ISSUE_SHARES} IS NOT NULL AND ${ISSUE_SHARES} > 0 AND ${EQUITY} IS NOT NULL AND ${EQUITY} > 0 THEN (${PRICE_USED} * ${ISSUE_SHARES}::numeric) / ${EQUITY} END`,
    info: {
      id: "pb",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  eps_ttm: {
    expression: EPS_TTM,
    info: {
      id: "eps_ttm",
      kind: KIND_NUMERIC,
      unit: UNIT_VND,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  roe: {
    expression: liveColumn("roe"),
    info: {
      id: "roe",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  roa: {
    expression: liveColumn("roa"),
    info: {
      id: "roa",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  net_margin: {
    expression: liveColumn("net_margin"),
    info: {
      id: "net_margin",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  gross_margin: {
    expression: liveColumn("gross_margin"),
    info: {
      id: "gross_margin",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_FUNDAMENTAL,
      appliesTo: ["normal"],
      priceDependent: false,
    },
  },
  revenue_growth_yoy: {
    expression: liveColumn("revenue_growth_yoy"),
    info: {
      id: "revenue_growth_yoy",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  profit_growth_yoy: {
    expression: liveColumn("profit_growth_yoy"),
    info: {
      id: "profit_growth_yoy",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  dividend_yield: {
    expression: sql`CASE WHEN ${DIVIDEND_TTM_PER_SHARE} IS NOT NULL AND ${PRICE_USED} IS NOT NULL AND ${PRICE_USED} > 0 THEN ${DIVIDEND_TTM_PER_SHARE} / ${PRICE_USED} END`,
    info: {
      id: "dividend_yield",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_FUNDAMENTAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  avg_traded_value_20d: {
    expression: liveColumn("avg_traded_value_20d"),
    info: {
      id: "avg_traded_value_20d",
      kind: KIND_NUMERIC,
      unit: UNIT_VND,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  price: {
    expression: PRICE_USED,
    info: {
      id: "price",
      kind: KIND_NUMERIC,
      unit: UNIT_PRICE,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  rsi14: {
    expression: liveColumn("rsi14"),
    info: {
      id: "rsi14",
      kind: KIND_NUMERIC,
      unit: UNIT_INDEX,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  price_vs_sma20: {
    expression: relativeChange("sma20"),
    info: {
      id: "price_vs_sma20",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  price_vs_sma50: {
    expression: relativeChange("sma50"),
    info: {
      id: "price_vs_sma50",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  price_vs_sma200: {
    expression: relativeChange("sma200"),
    info: {
      id: "price_vs_sma200",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  price_vs_bb_upper: {
    expression: relativeChange("bb_upper"),
    info: {
      id: "price_vs_bb_upper",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  price_vs_bb_lower: {
    expression: relativeChange("bb_lower"),
    info: {
      id: "price_vs_bb_lower",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  vol_ratio_20d: {
    expression: liveColumn("vol_ratio_20d"),
    info: {
      id: "vol_ratio_20d",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  change_1w: {
    expression: relativeChange("close_5d_ago"),
    info: {
      id: "change_1w",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  change_1m: {
    expression: relativeChange("close_21d_ago"),
    info: {
      id: "change_1m",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  change_3m: {
    expression: relativeChange("close_63d_ago"),
    info: {
      id: "change_3m",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  from_high_52w: {
    expression: relativeChange("high_52w"),
    info: {
      id: "from_high_52w",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  from_low_52w: {
    expression: relativeChange("low_52w"),
    info: {
      id: "from_low_52w",
      kind: KIND_NUMERIC,
      unit: UNIT_RATIO,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: true,
    },
  },
  macd_cross_up_age: {
    expression: liveColumn("macd_cross_up_age"),
    info: {
      id: "macd_cross_up_age",
      kind: KIND_NUMERIC,
      unit: UNIT_SESSIONS,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  macd_cross_down_age: {
    expression: liveColumn("macd_cross_down_age"),
    info: {
      id: "macd_cross_down_age",
      kind: KIND_NUMERIC,
      unit: UNIT_SESSIONS,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  exchange: {
    expression: liveColumn("exchange"),
    info: {
      id: "exchange",
      kind: KIND_ENUM,
      unit: UNIT_NONE,
      group: GROUP_DESCRIPTIVE,
      appliesTo: null,
      priceDependent: false,
    },
  },
  industry: {
    expression: liveColumn("industry"),
    info: {
      id: "industry",
      kind: KIND_ENUM,
      unit: UNIT_NONE,
      group: GROUP_DESCRIPTIVE,
      appliesTo: null,
      priceDependent: false,
    },
  },
  company_type: {
    expression: liveColumn("company_type"),
    info: {
      id: "company_type",
      kind: KIND_ENUM,
      unit: UNIT_NONE,
      group: GROUP_DESCRIPTIVE,
      appliesTo: null,
      priceDependent: false,
    },
  },
  kind: {
    expression: liveColumn("kind"),
    info: {
      id: "kind",
      kind: KIND_ENUM,
      unit: UNIT_NONE,
      group: GROUP_DESCRIPTIVE,
      appliesTo: null,
      priceDependent: false,
    },
  },
  golden_cross_5d: {
    expression: liveColumn("golden_cross_5d"),
    info: {
      id: "golden_cross_5d",
      kind: KIND_BOOLEAN,
      unit: UNIT_NONE,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
  macd_cross_up: {
    expression: liveColumn("macd_cross_up"),
    info: {
      id: "macd_cross_up",
      kind: KIND_BOOLEAN,
      unit: UNIT_NONE,
      group: GROUP_TECHNICAL,
      appliesTo: null,
      priceDependent: false,
    },
  },
};

export function applicableExpression(field: ScreenerFieldId): RawBuilder<unknown> {
  const { expression, info } = SCREENER_FIELDS[field];
  if (info.appliesTo === null) return expression;
  return sql`CASE WHEN ${sql.ref("live.company_type")} = ANY(${info.appliesTo}::text[]) THEN ${expression} END`;
}

export function listFieldInfo(): ScreenerFieldInfo[] {
  return SCREENER_FIELD_IDS.map((id) => SCREENER_FIELDS[id].info);
}
