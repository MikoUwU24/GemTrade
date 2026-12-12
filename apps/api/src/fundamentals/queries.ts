import {
  STATEMENT_PERIOD_LIMIT,
  type DividendsResponse,
  type PeersResponse,
  type ShareholdersResponse,
  type StatementsResponse,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { sql, type Kysely } from "kysely";

import { peerMedian } from "./peer-median.js";
import { isCompanyType, STATEMENT_ROWS, type CompanyType } from "./statement-rows.js";

const SOURCE = "Vietcap";
const SAFE_INTEGER_TEXT = /^-?\d+(\.0+)?$/;

export interface WarnLogger {
  warn(context: object, message: string): void;
}

type Period = "year" | "quarter";
type DividendItem = DividendsResponse["items"][number];
type PeerMetrics = PeersResponse["median"];
const METRICS = ["pe", "pb", "roe", "revenueGrowthYoy", "profitGrowthYoy"] as const satisfies readonly (keyof PeerMetrics)[];

export async function findCompanyType(db: Kysely<DB>, symbol: string): Promise<CompanyType | null> {
  const row = await db
    .selectFrom("company_profiles")
    .innerJoin("instruments", "instruments.symbol", "company_profiles.symbol")
    .select("company_profiles.company_type")
    .where("company_profiles.symbol", "=", symbol)
    .where("instruments.market", "=", "vn")
    .executeTakeFirst();
  return row !== undefined && isCompanyType(row.company_type) ? row.company_type : null;
}

export async function instrumentExists(db: Kysely<DB>, symbol: string): Promise<boolean> {
  const row = await db
    .selectFrom("instruments")
    .select("symbol")
    .where("symbol", "=", symbol)
    .where("market", "=", "vn")
    .executeTakeFirst();
  return row !== undefined;
}

/** Statement cells are integral VND; a fractional or unsafe value is shown as unavailable, never rounded. */
function toVnd(raw: string, context: { readonly symbol: string; readonly itemCode: string; readonly log: WarnLogger }): number | null {
  const value = Number(raw);
  if (SAFE_INTEGER_TEXT.test(raw) && Number.isSafeInteger(value)) return value;
  context.log.warn({ ...context, raw }, "financial statement value is not a safe integer VND; shown as unavailable");
  return null;
}

function periodKey(year: number, quarter: number): string {
  return `${String(year)}-${String(quarter)}`;
}

export async function loadStatements(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly companyType: CompanyType; readonly period: Period; readonly log: WarnLogger },
): Promise<StatementsResponse> {
  const { symbol, companyType, period, log } = input;
  const periods = await db
    .selectFrom("financial_statements")
    .select(["fiscal_year", "fiscal_quarter", (eb) => eb.fn.max("public_date").as("public_date")])
    .where("symbol", "=", symbol)
    .where("period_type", "=", period)
    .groupBy(["fiscal_year", "fiscal_quarter"])
    .orderBy("fiscal_year", "desc")
    .orderBy("fiscal_quarter", "desc")
    .limit(STATEMENT_PERIOD_LIMIT[period])
    .execute();
  const specs = STATEMENT_ROWS[companyType];
  const cells = periods.length === 0
    ? []
    : await db
        .selectFrom("financial_statements")
        .select(["fiscal_year", "fiscal_quarter", "item_code", "statement", "value"])
        .where("symbol", "=", symbol)
        .where("period_type", "=", period)
        .where("item_code", "in", specs.map((spec) => spec.itemCode))
        .where("fiscal_year", ">=", Math.min(...periods.map((row) => row.fiscal_year)))
        .execute();
  const byCell = new Map(cells.map((cell) => [`${cell.statement}:${cell.item_code}:${periodKey(cell.fiscal_year, cell.fiscal_quarter)}`, cell.value]));
  const rows = specs.map((spec) => ({
    itemCode: spec.itemCode,
    label: spec.label,
    values: periods.map((row) => {
      const raw = byCell.get(`${spec.statement}:${spec.itemCode}:${periodKey(row.fiscal_year, row.fiscal_quarter)}`);
      return raw === undefined ? null : toVnd(String(raw), { symbol, itemCode: spec.itemCode, log });
    }),
  }));
  const fiscal = periods.map((row) => ({ fiscalYear: row.fiscal_year, fiscalQuarter: row.fiscal_quarter, publicDate: row.public_date }));
  if (period === "year") {
    return { symbol, source: SOURCE, companyType, period, rows, periods: fiscal.map((row) => ({ ...row, fiscalQuarter: 0 as const })) };
  }
  return { symbol, source: SOURCE, companyType, period, rows, periods: fiscal };
}

interface SnapshotPeerRow {
  readonly symbol: string;
  readonly as_of: string | null;
  readonly latest_fiscal_year: number | null;
  readonly latest_fiscal_quarter: number | null;
  readonly pe: string | null;
  readonly pb: string | null;
  readonly roe: string | null;
  readonly revenue_growth_yoy: string | null;
  readonly profit_growth_yoy: string | null;
}

function numberOrNull(raw: string | null): number | null {
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function periodLabel(year: number | null, quarter: number | null): string {
  if (year === null) return "—";
  return quarter === null || quarter === 0 ? `Năm ${String(year)}` : `Q${String(quarter)}/${String(year)}`;
}

function toMetrics(row: SnapshotPeerRow): PeerMetrics {
  return {
    pe: numberOrNull(row.pe),
    pb: numberOrNull(row.pb),
    roe: numberOrNull(row.roe),
    revenueGrowthYoy: numberOrNull(row.revenue_growth_yoy),
    profitGrowthYoy: numberOrNull(row.profit_growth_yoy),
  };
}

const NO_MEDIAN: PeerMetrics = { pe: null, pb: null, roe: null, revenueGrowthYoy: null, profitGrowthYoy: null };

export async function loadPeers(db: Kysely<DB>, symbol: string): Promise<PeersResponse> {
  const profile = await db.selectFrom("company_profiles").select("industry").where("symbol", "=", symbol).executeTakeFirst();
  const industry = profile?.industry ?? null;
  if (industry === null) {
    return { symbol, source: SOURCE, industry: null, asOf: null, period: "—", peers: [], median: NO_MEDIAN, medianReason: null, reason: "no_industry" };
  }
  // gold.* is not in the Kysely schema (dbt output); explicit columns, never SELECT *.
  const result = await sql<SnapshotPeerRow>`
    SELECT s.symbol, to_char(s.as_of, 'YYYY-MM-DD') AS as_of, s.latest_fiscal_year, s.latest_fiscal_quarter,
           s.pe::text AS pe, s.pb::text AS pb, s.roe::text AS roe,
           s.revenue_growth_yoy::text AS revenue_growth_yoy, s.profit_growth_yoy::text AS profit_growth_yoy
    FROM gold.screener_snapshot s
    JOIN company_profiles p ON p.symbol = s.symbol
    WHERE p.industry = ${industry} AND s.as_of = (SELECT max(as_of) FROM gold.screener_snapshot)
    ORDER BY s.market_cap DESC NULLS LAST, s.symbol
  `.execute(db);
  const rows = result.rows;
  const own = rows.find((row) => row.symbol === symbol);
  const peers = rows.map((row) => ({
    ...toMetrics(row),
    symbol: row.symbol,
    self: row.symbol === symbol,
    period: periodLabel(row.latest_fiscal_year, row.latest_fiscal_quarter),
  }));
  const median = Object.fromEntries(METRICS.map((metric) => [metric, peerMedian(peers.map((peer) => peer[metric]))])) as PeerMetrics;
  const anyMissing = METRICS.some((metric) => median[metric] === null);
  return {
    symbol,
    source: SOURCE,
    industry,
    asOf: rows[0]?.as_of ?? null,
    period: own === undefined ? "—" : periodLabel(own.latest_fiscal_year, own.latest_fiscal_quarter),
    peers,
    median,
    medianReason: anyMissing ? "fewer_than_5" : null,
    reason: null,
  };
}

export async function loadShareholders(db: Kysely<DB>, symbol: string): Promise<ShareholdersResponse> {
  const rows = await db
    .selectFrom("company_shareholders")
    .select(["owner_name", "owner_code", "position", "quantity", "percentage", "owner_type", "public_date"])
    .where("symbol", "=", symbol)
    .orderBy("percentage", "desc")
    .orderBy("owner_name")
    .execute();
  return {
    symbol,
    source: SOURCE,
    items: rows.map((row) => ({
      ownerName: row.owner_name,
      ownerCode: row.owner_code,
      position: row.position,
      quantity: row.quantity,
      percentage: Number(row.percentage),
      ownerType: row.owner_type,
      publicDate: row.public_date,
    })),
  };
}

/** Cash and stock dividends; bonus shares are not dividends and conflicting reports are left out. */
export async function loadDividends(db: Kysely<DB>, symbol: string): Promise<DividendsResponse> {
  const rows = await db
    .selectFrom("corporate_actions")
    .select(["kind", "ex_date", "record_date", "payment_date", "cash_per_share", "ratio_numerator", "ratio_denominator", "source"])
    .where("symbol", "=", symbol)
    .where("kind", "in", ["cash_dividend", "stock_dividend"])
    .where("status", "<>", "conflict")
    .orderBy("ex_date", "desc")
    .execute();
  return {
    symbol,
    items: rows.map((row) => ({
      kind: row.kind as DividendItem["kind"],
      exDate: row.ex_date,
      recordDate: row.record_date,
      paymentDate: row.payment_date,
      cashPerShare: row.cash_per_share,
      ratioNumerator: row.ratio_numerator,
      ratioDenominator: row.ratio_denominator,
      source: row.source as DividendItem["source"],
    })),
  };
}
