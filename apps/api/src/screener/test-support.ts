import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { DB } from "@gemtrade/db";
import { type Kysely, sql } from "kysely";

const FIXTURE_DDL_PATH = fileURLToPath(
  new URL("../../test-fixtures/gold-screener-snapshot.sql", import.meta.url),
);

const DEFAULT_SNAPSHOT_DATE = "2030-04-01";
const DEFAULT_EXCHANGE = "HOSE";
const DEFAULT_KIND = "stock";

export interface SnapshotRow {
  readonly as_of: string | null;
  readonly symbol: string;
  readonly exchange: string | null;
  readonly kind: string | null;
  readonly company_type: string | null;
  readonly industry: string | null;
  readonly price_date: string | null;
  readonly price: number | null;
  readonly volume: number | null;
  readonly issue_shares: number | null;
  readonly market_cap: number | null;
  readonly latest_fiscal_year: number | null;
  readonly latest_fiscal_quarter: number | null;
  readonly net_income_ttm: number | null;
  readonly revenue_ttm: number | null;
  readonly eps_ttm: number | null;
  readonly equity: number | null;
  readonly total_assets: number | null;
  readonly pe: number | null;
  readonly pb: number | null;
  readonly roe: number | null;
  readonly roa: number | null;
  readonly net_margin: number | null;
  readonly gross_margin: number | null;
  readonly revenue_growth_yoy: number | null;
  readonly profit_growth_yoy: number | null;
  readonly rsi14: number | null;
  readonly sma20: number | null;
  readonly sma50: number | null;
  readonly sma200: number | null;
  readonly bb_upper: number | null;
  readonly bb_lower: number | null;
  readonly above_sma200: boolean | null;
  readonly golden_cross_5d: boolean | null;
  readonly macd_cross_up: boolean | null;
  readonly vol_ratio_20d: number | null;
  readonly close_5d_ago: number | null;
  readonly close_21d_ago: number | null;
  readonly close_63d_ago: number | null;
  readonly high_52w: number | null;
  readonly low_52w: number | null;
  readonly avg_traded_value_20d: number | null;
  readonly macd_cross_up_age: number | null;
  readonly macd_cross_down_age: number | null;
  readonly dividend_ttm_per_share: number | null;
  readonly built_at: Date | string | null;
}

export type SnapshotRowInput = Partial<SnapshotRow> & { readonly symbol: string };

const SNAPSHOT_COLUMNS: readonly (keyof SnapshotRow)[] = [
  "as_of",
  "symbol",
  "exchange",
  "kind",
  "company_type",
  "industry",
  "price_date",
  "price",
  "volume",
  "issue_shares",
  "market_cap",
  "latest_fiscal_year",
  "latest_fiscal_quarter",
  "net_income_ttm",
  "revenue_ttm",
  "eps_ttm",
  "equity",
  "total_assets",
  "pe",
  "pb",
  "roe",
  "roa",
  "net_margin",
  "gross_margin",
  "revenue_growth_yoy",
  "profit_growth_yoy",
  "rsi14",
  "sma20",
  "sma50",
  "sma200",
  "bb_upper",
  "bb_lower",
  "above_sma200",
  "golden_cross_5d",
  "macd_cross_up",
  "vol_ratio_20d",
  "close_5d_ago",
  "close_21d_ago",
  "close_63d_ago",
  "high_52w",
  "low_52w",
  "avg_traded_value_20d",
  "macd_cross_up_age",
  "macd_cross_down_age",
  "dividend_ttm_per_share",
  "built_at",
];

const DEFAULT_SNAPSHOT_ROW: Omit<SnapshotRow, "symbol"> = {
  as_of: DEFAULT_SNAPSHOT_DATE,
  exchange: DEFAULT_EXCHANGE,
  kind: DEFAULT_KIND,
  company_type: null,
  industry: null,
  price_date: DEFAULT_SNAPSHOT_DATE,
  price: null,
  volume: null,
  issue_shares: null,
  market_cap: null,
  latest_fiscal_year: null,
  latest_fiscal_quarter: null,
  net_income_ttm: null,
  revenue_ttm: null,
  eps_ttm: null,
  equity: null,
  total_assets: null,
  pe: null,
  pb: null,
  roe: null,
  roa: null,
  net_margin: null,
  gross_margin: null,
  revenue_growth_yoy: null,
  profit_growth_yoy: null,
  rsi14: null,
  sma20: null,
  sma50: null,
  sma200: null,
  bb_upper: null,
  bb_lower: null,
  above_sma200: null,
  golden_cross_5d: null,
  macd_cross_up: null,
  vol_ratio_20d: null,
  close_5d_ago: null,
  close_21d_ago: null,
  close_63d_ago: null,
  high_52w: null,
  low_52w: null,
  avg_traded_value_20d: null,
  macd_cross_up_age: null,
  macd_cross_down_age: null,
  dividend_ttm_per_share: null,
  built_at: null,
};

function normalizeSnapshotRow(input: SnapshotRowInput): SnapshotRow {
  const definedEntries = Object.entries(input).filter(([, value]) => value !== undefined);
  return {
    ...DEFAULT_SNAPSHOT_ROW,
    ...(Object.fromEntries(definedEntries) as SnapshotRowInput),
  };
}

export async function createGoldSnapshotFixture(db: Kysely<DB>): Promise<void> {
  const ddl = await readFile(FIXTURE_DDL_PATH, "utf8");
  await sql`CREATE SCHEMA IF NOT EXISTS gold`.execute(db);
  await sql`DROP TABLE IF EXISTS gold.screener_snapshot_history`.execute(db);
  await sql`DROP TABLE IF EXISTS gold.screener_snapshot`.execute(db);
  await sql.raw(ddl).execute(db);
}

async function insertRowsIntoTable(
  db: Kysely<DB>,
  table: "screener_snapshot" | "screener_snapshot_history",
  rows: readonly SnapshotRowInput[],
): Promise<void> {
  if (rows.length === 0) return;

  const columnIds = SNAPSHOT_COLUMNS.map((column) => sql.id(column));
  const valueTuples = rows.map((input) => {
    const normalized = normalizeSnapshotRow(input);
    const values = SNAPSHOT_COLUMNS.map((column) => sql`${normalized[column]}`);
    return sql`(${sql.join(values)})`;
  });

  await sql`
    INSERT INTO gold.${sql.id(table)} (${sql.join(columnIds)})
    VALUES ${sql.join(valueTuples)}
  `.execute(db);
}

export async function insertSnapshotRows(
  db: Kysely<DB>,
  rows: readonly SnapshotRowInput[],
): Promise<void> {
  await insertRowsIntoTable(db, "screener_snapshot", rows);
}

export async function insertHistorySnapshotRows(
  db: Kysely<DB>,
  rows: readonly SnapshotRowInput[],
): Promise<void> {
  await insertRowsIntoTable(db, "screener_snapshot_history", rows);
}

export async function dropGoldSnapshotFixture(db: Kysely<DB>): Promise<void> {
  await sql`DROP TABLE IF EXISTS gold.screener_snapshot_history`.execute(db);
  await sql`DROP TABLE IF EXISTS gold.screener_snapshot`.execute(db);
}
