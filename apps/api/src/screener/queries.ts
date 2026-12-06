import {
  SCREEN_EXPORT_MAX_ROWS,
  type ScreenerFieldId,
  type ScreenQuery,
  type ScreenResult,
  type ScreenRow,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type Kysely, type RawBuilder, sql } from "kysely";
import { compileConditions, compileOrderBy, selectedFields } from "./compile.js";
import { applicableExpression, SCREENER_FIELDS } from "./fields.js";
import { liveSnapshotSource } from "./live-source.js";

const PG_UNDEFINED_TABLE_CODE = "42P01";
const FIELD_ALIAS_PREFIX = "f_";

type ScreenCellValue = number | string | boolean | null;

interface PageBounds {
  readonly limit: number;
  readonly offset: number;
}

export class SnapshotMissingError extends Error {
  constructor(
    message = "Screener snapshot table gold.screener_snapshot is unavailable. Run the dbt gold snapshot job.",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SnapshotMissingError";
  }
}

function isUndefinedTableError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === PG_UNDEFINED_TABLE_CODE
  );
}

async function withSnapshotErrorHandling<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error: unknown) {
    if (isUndefinedTableError(error)) {
      throw new SnapshotMissingError(
        "Screener snapshot table gold.screener_snapshot does not exist. Run the dbt gold snapshot job.",
        { cause: error },
      );
    }
    throw error;
  }
}

function fieldAlias(field: ScreenerFieldId): string {
  return `${FIELD_ALIAS_PREFIX}${field}`;
}

function coerceFieldValue(field: ScreenerFieldId, raw: unknown): ScreenCellValue {
  if (raw === null || raw === undefined) return null;
  const { kind } = SCREENER_FIELDS[field].info;
  switch (kind) {
    case "numeric":
      return typeof raw === "number" ? raw : Number(raw);
    case "boolean":
      return Boolean(raw);
    case "enum":
      return String(raw);
  }
}

function mapRawRow(
  rawRow: Readonly<Record<string, unknown>>,
  fields: readonly ScreenerFieldId[],
): ScreenRow {
  const values: Partial<Record<ScreenerFieldId, ScreenCellValue>> = {};
  for (const field of fields) {
    values[field] = coerceFieldValue(field, rawRow[fieldAlias(field)]);
  }

  const companyType = rawRow["company_type"];
  const industry = rawRow["industry"];

  return {
    symbol: String(rawRow["symbol"]),
    exchange: String(rawRow["exchange"]),
    kind: String(rawRow["kind"]),
    companyType: companyType === null || companyType === undefined ? null : String(companyType),
    industry: industry === null || industry === undefined ? null : String(industry),
    priceSource: rawRow["price_source"] === "live" ? "live" : "eod",
    values,
  };
}

function buildSelectList(fields: readonly ScreenerFieldId[]): RawBuilder<unknown> {
  const columns: RawBuilder<unknown>[] = [
    sql.ref("live.symbol"),
    sql.ref("live.exchange"),
    sql.ref("live.kind"),
    sql.ref("live.company_type"),
    sql.ref("live.industry"),
    sql.ref("live.price_source"),
    ...fields.map((field) => sql`${applicableExpression(field)} AS ${sql.id(fieldAlias(field))}`),
  ];
  return sql.join(columns);
}

async function fetchScreenRows(
  db: Kysely<DB>,
  query: ScreenQuery,
  bounds: PageBounds,
): Promise<ScreenRow[]> {
  const fields = selectedFields(query);
  const selectList = buildSelectList(fields);
  const whereClause = compileConditions(query.conditions);
  const orderByClause = compileOrderBy(query.sort);

  const result = await withSnapshotErrorHandling(async () =>
    sql<Record<string, unknown>>`
      SELECT ${selectList}
      FROM ${liveSnapshotSource()} AS live
      WHERE ${whereClause}
      ORDER BY ${orderByClause}
      LIMIT ${bounds.limit}
      OFFSET ${bounds.offset}
    `.execute(db),
  );

  return result.rows.map((rawRow) => mapRawRow(rawRow, fields));
}

export async function getSnapshotAsOf(db: Kysely<DB>): Promise<string> {
  const result = await withSnapshotErrorHandling(async () =>
    sql<{ readonly as_of: string | null }>`
      SELECT to_char(max(as_of), 'YYYY-MM-DD') AS as_of
      FROM gold.screener_snapshot
    `.execute(db),
  );

  const asOf = result.rows[0]?.as_of ?? null;
  if (asOf === null) {
    throw new SnapshotMissingError(
      "Screener snapshot table gold.screener_snapshot is empty. Run the dbt gold snapshot job.",
    );
  }
  return asOf;
}

export async function runScreen(db: Kysely<DB>, query: ScreenQuery): Promise<ScreenResult> {
  const asOf = await getSnapshotAsOf(db);
  const whereClause = compileConditions(query.conditions);

  const countResult = await withSnapshotErrorHandling(async () =>
    sql<{ readonly total: string }>`
      SELECT count(*)::text AS total
      FROM ${liveSnapshotSource()} AS live
      WHERE ${whereClause}
    `.execute(db),
  );
  const total = Number(countResult.rows[0]?.total ?? 0);

  const rows = await fetchScreenRows(db, query, {
    limit: query.limit,
    offset: query.offset,
  });

  return {
    asOf,
    total,
    offset: query.offset,
    limit: query.limit,
    rows,
  };
}

/**
 * Yields up to SCREEN_EXPORT_MAX_ROWS rows matching the query, ignoring limit/offset.
 * Uses a capped query rather than Kysely `.stream()` because `pg-cursor` is not installed
 * and `@gemtrade/db` configures `PostgresDialect` without a cursor implementation.
 */
export async function* streamScreen(db: Kysely<DB>, query: ScreenQuery): AsyncIterable<ScreenRow> {
  const rows = await fetchScreenRows(db, query, {
    limit: SCREEN_EXPORT_MAX_ROWS,
    offset: 0,
  });
  for (const row of rows) {
    yield row;
  }
}
