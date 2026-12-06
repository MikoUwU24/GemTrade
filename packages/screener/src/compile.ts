import type {
  NUMERIC_COMPARISON_OPS,
  ScreenCondition,
  ScreenerFieldId,
  ScreenQuery,
} from "@gemtrade/contracts";
import { type RawBuilder, sql } from "kysely";
import { applicableExpression } from "./fields.js";

type NumericComparisonOperator = (typeof NUMERIC_COMPARISON_OPS)[number];

const COMPARISON_SQL: Readonly<Record<NumericComparisonOperator, RawBuilder<unknown>>> = {
  gt: sql`>`,
  gte: sql`>=`,
  lt: sql`<`,
  lte: sql`<=`,
};

const SORT_DIRECTION_SQL: Readonly<Record<ScreenQuery["sort"]["direction"], RawBuilder<unknown>>> =
  {
    asc: sql`ASC`,
    desc: sql`DESC`,
  };

function compileCondition(condition: ScreenCondition): RawBuilder<boolean> {
  const expression = applicableExpression(condition.field);
  switch (condition.op) {
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return sql<boolean>`(${expression}) ${COMPARISON_SQL[condition.op]} ${condition.value}`;
    case "between":
      return sql<boolean>`(${expression}) BETWEEN ${condition.min} AND ${condition.max}`;
    case "in":
      return sql<boolean>`(${expression}) = ANY(${condition.values}::text[])`;
    case "is":
      return condition.value
        ? sql<boolean>`(${expression}) IS TRUE`
        : sql<boolean>`(${expression}) IS FALSE`;
  }
}

export function compileConditions(conditions: readonly ScreenCondition[]): RawBuilder<boolean> {
  if (conditions.length === 0) return sql<boolean>`true`;
  const clauses = conditions.map(compileCondition);
  return sql<boolean>`${sql.join(clauses, sql` AND `)}`;
}

export function compileOrderBy(sort: ScreenQuery["sort"]): RawBuilder<unknown> {
  const expression =
    sort.field === "symbol" ? sql.ref("live.symbol") : applicableExpression(sort.field);
  const direction = SORT_DIRECTION_SQL[sort.direction];
  return sql`${expression} ${direction} NULLS LAST, ${sql.ref("live.symbol")} ASC`;
}

export function selectedFields(query: ScreenQuery): ScreenerFieldId[] {
  const seen = new Set<ScreenerFieldId>();
  const ordered: ScreenerFieldId[] = [];
  const include = (field: ScreenerFieldId): void => {
    if (seen.has(field)) return;
    seen.add(field);
    ordered.push(field);
  };

  for (const column of query.columns) include(column);
  for (const condition of query.conditions) include(condition.field);
  if (query.sort.field !== "symbol") include(query.sort.field);

  return ordered;
}
