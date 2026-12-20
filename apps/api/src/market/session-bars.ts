import { INTERNATIONAL_MARKETS, type InternationalMarket, MARKET_TIME_ZONE } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { type DailyBar, tradingDateOf } from "@gemtrade/trading-core";
import { loadMarketSessionWindow } from "@gemtrade/trading-store";
import { type Kysely, sql } from "kysely";

/** Trading hours from open to close; the TSE lunch break counts, since today's bars stay current. */
export interface OpenSession {
  readonly date: string;
  readonly opensAt: Date;
  readonly closesAt: Date;
}

export async function loadOpenSession(
  db: Kysely<DB>,
  input: { readonly market: InternationalMarket; readonly now: Date },
): Promise<OpenSession | null> {
  const { market, now } = input;
  const window = await loadMarketSessionWindow(db, {
    market,
    tradingDate: tradingDateOf(now, MARKET_TIME_ZONE[market]),
  });
  if (window === null || now < window.opensAt || now >= window.closesAt) return null;
  return { date: window.date, opensAt: window.opensAt, closesAt: window.closesAt };
}

export interface SessionBar extends DailyBar {
  /** IEX carries a small share of US volume, so its bars give prices but not the session's volume. */
  readonly isPartialVolume: boolean;
}

interface SessionBarRow extends Omit<SessionBar, "date"> {
  readonly symbol: string;
  readonly ts: Date;
}

export interface SessionBars {
  readonly bySymbol: ReadonlyMap<string, readonly SessionBar[]>;
  readonly latestStart: Date | null;
}

/** Start of the newest 15-minute bar of the market's basket in the open session, or null. */
export async function loadLatestBarStart(
  db: Kysely<DB>,
  input: { readonly market: InternationalMarket; readonly session: OpenSession | null },
): Promise<Date | null> {
  const { market, session } = input;
  if (session === null) return null;
  const inBasket = sql`
    ts >= ${session.opensAt} AND ts < ${session.closesAt}
    AND symbol IN (SELECT symbol FROM instrument_groups WHERE code = ${INTERNATIONAL_MARKETS[market].universeGroup})`;
  const liveStart = market === "us" ? sql`, (SELECT max(ts) FROM ohlcv_15m WHERE ${inBasket})` : sql``;
  const { rows } = await sql<{ readonly start: Date | null }>`
    SELECT greatest((SELECT max(ts) FROM ohlcv_15m_delayed WHERE ${inBasket})${liveStart}) AS start
  `.execute(db);
  return rows[0]?.start ?? null;
}

function groupBySymbol(rows: readonly SessionBarRow[], date: string): Map<string, SessionBar[]> {
  const delayed = new Set(rows.filter((row) => !row.isPartialVolume).map((row) => row.symbol));
  const bySymbol = new Map<string, SessionBar[]>();
  for (const { symbol, open, high, low, close, volume, isPartialVolume } of rows) {
    if (isPartialVolume && delayed.has(symbol)) continue;
    const bars = bySymbol.get(symbol) ?? [];
    bySymbol.set(symbol, bars);
    bars.push({ date, open, high, low, close, volume, isPartialVolume });
  }
  return bySymbol;
}

/**
 * Today's 15-minute bars (BR-201): the delayed table for every market, plus the bars built from the
 * live IEX minutes for the US realtime basket, which has no delayed feed.
 */
export async function loadSessionBars(
  db: Kysely<DB>,
  input: {
    readonly symbols: readonly string[];
    readonly market: InternationalMarket;
    readonly session: OpenSession | null;
  },
): Promise<SessionBars> {
  const { symbols, market, session } = input;
  if (session === null || symbols.length === 0) return { bySymbol: new Map(), latestStart: null };
  const inWindow = sql`ts >= ${session.opensAt} AND ts < ${session.closesAt} AND symbol IN (${sql.join([...symbols])})`;
  const liveBars =
    market === "us"
      ? sql`UNION ALL SELECT symbol, ts, open, high, low, close, volume, true FROM ohlcv_15m WHERE ${inWindow}`
      : sql``;
  const { rows } = await sql<SessionBarRow>`
    SELECT symbol, ts, open, high, low, close, volume, false AS "isPartialVolume"
    FROM ohlcv_15m_delayed
    WHERE ${inWindow}
    ${liveBars}
    ORDER BY ts
  `.execute(db);
  return { bySymbol: groupBySymbol(rows, session.date), latestStart: rows.at(-1)?.ts ?? null };
}
