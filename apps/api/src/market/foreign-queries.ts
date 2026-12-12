import { foreignFlowSchema, type ForeignDaily, type ForeignFlow } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { vnTradingDate } from "./quotes.js";

const PIPELINE_SIZE = 200;
// A daily row has no snapshot time; the close (15:00 VN) stands in for it in ranked lists.
const DAILY_CLOSE_SUFFIX = "T15:00:00+07:00";

export interface WarnLogger {
  warn(context: object, message: string): void;
}

function parseFlow(raw: string, context: { readonly symbol: string; readonly log: WarnLogger }): ForeignFlow | null {
  try {
    const parsed = foreignFlowSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
    context.log.warn({ key: `foreign:${context.symbol}`, issues: parsed.error.issues }, "invalid foreign snapshot in Valkey; skipped");
  } catch (error) {
    context.log.warn({ err: error, key: `foreign:${context.symbol}` }, "corrupt foreign snapshot JSON in Valkey; skipped");
  }
  return null;
}

/** Pipelined `HGET foreign:{sym} json` (in batches of 200); missing or malformed snapshots are skipped. */
export async function readForeignHashes(
  redis: Pick<Redis, "pipeline">,
  symbols: readonly string[],
  log: WarnLogger,
): Promise<Map<string, ForeignFlow>> {
  const flows = new Map<string, ForeignFlow>();
  for (let start = 0; start < symbols.length; start += PIPELINE_SIZE) {
    const chunk = symbols.slice(start, start + PIPELINE_SIZE);
    const pipeline = redis.pipeline();
    for (const symbol of chunk) pipeline.hget(`foreign:${symbol}`, "json");
    const replies = (await pipeline.exec()) ?? [];
    for (const [index, symbol] of chunk.entries()) {
      const [error, raw] = replies[index] ?? [null, null];
      if (error !== null) {
        log.warn({ symbol, err: error }, "foreign snapshot unreadable; skipped");
        continue;
      }
      if (typeof raw !== "string") continue;
      const flow = parseFlow(raw, { symbol, log });
      if (flow !== null) flows.set(symbol, flow);
    }
  }
  return flows;
}

export function isFromVnDay(flow: Pick<ForeignFlow, "ts">, now: Date): boolean {
  return vnTradingDate(new Date(flow.ts)) === vnTradingDate(now);
}

export async function listedStockSymbols(db: Kysely<DB>): Promise<string[]> {
  const rows = await db
    .selectFrom("instruments")
    .select("symbol")
    .where("market", "=", "vn")
    .where("kind", "=", "stock")
    .where("status", "=", "listed")
    .orderBy("symbol")
    .execute();
  return rows.map((row) => row.symbol);
}

interface DailyRow {
  readonly symbol: string;
  readonly date: string;
  readonly buy_volume: number;
  readonly buy_value: number;
  readonly sell_volume: number;
  readonly sell_value: number;
  readonly room_remaining: number | null;
}

function toDaily(row: DailyRow): ForeignDaily {
  return {
    symbol: row.symbol,
    date: row.date,
    buyVolume: row.buy_volume,
    buyValue: row.buy_value,
    sellVolume: row.sell_volume,
    sellValue: row.sell_value,
    netVolume: row.buy_volume - row.sell_volume,
    netValue: row.buy_value - row.sell_value,
    roomRemaining: row.room_remaining,
  };
}

const DAILY_COLUMNS = ["symbol", "date", "buy_volume", "buy_value", "sell_volume", "sell_value", "room_remaining"] as const;

export async function listForeignDays(db: Kysely<DB>, symbol: string, days: number): Promise<ForeignDaily[]> {
  const rows = await db
    .selectFrom("foreign_flows_daily")
    .select(DAILY_COLUMNS)
    .where("symbol", "=", symbol)
    .orderBy("date", "desc")
    .limit(days)
    .execute();
  return rows.map(toDaily);
}

/** Every stock's row on the latest stored date, as flows stamped at that day's close. */
export async function latestDailyFlows(db: Kysely<DB>): Promise<{ readonly date: string | null; readonly flows: ForeignFlow[] }> {
  const latest = await db.selectFrom("foreign_flows_daily").select((eb) => eb.fn.max("date").as("date")).executeTakeFirst();
  const date = latest?.date ?? null;
  if (date === null) return { date: null, flows: [] };
  const rows = await db.selectFrom("foreign_flows_daily").select(DAILY_COLUMNS).where("date", "=", date).execute();
  const ts = Date.parse(`${date}${DAILY_CLOSE_SUFFIX}`);
  return {
    date,
    flows: rows.map((row) => {
      const { date: _date, ...daily } = toDaily(row);
      void _date;
      return { ...daily, ts };
    }),
  };
}

/** Top net buyers (net > 0, largest first) and sellers (net < 0, most negative first). */
export function rankByNetValue(flows: readonly ForeignFlow[], limit: number): { readonly buy: ForeignFlow[]; readonly sell: ForeignFlow[] } {
  const buy = flows.filter((flow) => flow.netValue > 0).toSorted((a, b) => b.netValue - a.netValue);
  const sell = flows.filter((flow) => flow.netValue < 0).toSorted((a, b) => a.netValue - b.netValue);
  return { buy: buy.slice(0, limit), sell: sell.slice(0, limit) };
}
