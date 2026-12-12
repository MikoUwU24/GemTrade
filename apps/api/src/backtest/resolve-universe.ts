import {
  BACKTEST_MAX_SYMBOLS,
  screenQuerySchema,
  type BacktestSpec,
  type ScreenQuery,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import {
  compileConditions,
  liveSnapshotSource,
  runScreenOnHistory,
  SnapshotMissingError,
  withSnapshotErrorHandling,
} from "@gemtrade/screener";
import { type Kysely, sql } from "kysely";

import { assertVnInstrument, findInstrumentMarket } from "../market/guards.js";
import { getSnapshotAsOf } from "../screener/queries.js";

const ALLOWED_INSTRUMENT_KINDS = ["stock", "etf"] as const;
const HISTORY_TABLE = "gold.screener_snapshot_history";
const WARNING_SURVIVORSHIP_BIAS = "survivorship_bias";
const WARNING_UNIVERSE_TRUNCATED = "universe_truncated";

export interface ResolveUniverseInput {
  readonly userId: string;
  readonly spec: BacktestSpec;
}

export type ResolvedUniverseOutcome =
  | { readonly kind: "ok"; readonly symbols: readonly string[]; readonly warnings: readonly string[] }
  | { readonly kind: "not_found"; readonly resource: "watchlist" | "screen"; readonly id: string }
  | { readonly kind: "invalid_screen"; readonly id: string; readonly reason: string }
  | { readonly kind: "empty" };

async function filterAllowedEquitySymbols(
  db: Kysely<DB>,
  candidates: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(candidates)];
  if (unique.length === 0) return [];
  const rows = await db
    .selectFrom("instruments")
    .select("symbol")
    .where("symbol", "in", unique)
    .where("market", "=", "vn")
    .where("kind", "in", ALLOWED_INSTRUMENT_KINDS)
    .orderBy("symbol", "asc")
    .execute();
  return rows.map((row) => row.symbol);
}

async function rankAndCapSymbols(db: Kysely<DB>, symbols: readonly string[]): Promise<string[]> {
  try {
    const ranked = await withSnapshotErrorHandling(async () =>
      sql<{ readonly symbol: string }>`
        SELECT u.symbol
        FROM unnest(${[...symbols]}::text[]) AS u(symbol)
        LEFT JOIN gold.screener_snapshot s ON s.symbol = u.symbol
        ORDER BY s.market_cap DESC NULLS LAST, u.symbol ASC
        LIMIT ${BACKTEST_MAX_SYMBOLS}
      `.execute(db),
    );
    return ranked.rows.map((row) => row.symbol);
  } catch (error: unknown) {
    if (error instanceof SnapshotMissingError) {
      return [...symbols].sort().slice(0, BACKTEST_MAX_SYMBOLS);
    }
    throw error;
  }
}

async function finalizeUniverse(
  db: Kysely<DB>,
  rawSymbols: readonly string[],
  baseWarnings: readonly string[],
): Promise<ResolvedUniverseOutcome> {
  const allowed = await filterAllowedEquitySymbols(db, rawSymbols);
  if (allowed.length === 0) return { kind: "empty" };

  if (allowed.length <= BACKTEST_MAX_SYMBOLS) {
    return { kind: "ok", symbols: allowed, warnings: [...baseWarnings] };
  }

  const capped = await rankAndCapSymbols(db, allowed);
  return {
    kind: "ok",
    symbols: capped,
    warnings: [...baseWarnings, WARNING_UNIVERSE_TRUNCATED],
  };
}

async function resolveWatchlistSymbols(
  db: Kysely<DB>,
  userId: string,
  watchlistId: string,
): Promise<ResolvedUniverseOutcome> {
  const watchlist = await db
    .selectFrom("watchlists")
    .select("id")
    .where("id", "=", watchlistId)
    .where("user_id", "=", userId)
    .executeTakeFirst();
  if (watchlist === undefined) {
    return { kind: "not_found", resource: "watchlist", id: watchlistId };
  }

  const items = await db
    .selectFrom("watchlist_items")
    .select("symbol")
    .where("watchlist_id", "=", watchlistId)
    .orderBy("position", "asc")
    .execute();
  return finalizeUniverse(
    db,
    items.map((item) => item.symbol),
    [],
  );
}

async function hasHistorySnapshotAt(db: Kysely<DB>, asOf: string): Promise<boolean> {
  try {
    const result = await withSnapshotErrorHandling(
      async () =>
        sql<{ readonly present: number }>`
          SELECT 1 AS present
          FROM gold.screener_snapshot_history
          WHERE as_of = ${asOf}::date
            AND kind IN ('stock', 'etf')
          LIMIT 1
        `.execute(db),
      HISTORY_TABLE,
    );
    return result.rows.length > 0;
  } catch (error: unknown) {
    if (error instanceof SnapshotMissingError) return false;
    throw error;
  }
}

async function runScreenOnLiveSnapshot(
  db: Kysely<DB>,
  query: Pick<ScreenQuery, "conditions">,
): Promise<string[]> {
  await getSnapshotAsOf(db);
  const whereClause = compileConditions(query.conditions);
  const result = await withSnapshotErrorHandling(async () =>
    sql<{ readonly symbol: string }>`
      SELECT live.symbol
      FROM ${liveSnapshotSource()} AS live
      WHERE ${whereClause}
      ORDER BY live.symbol ASC
    `.execute(db),
  );
  return result.rows.map((row) => row.symbol);
}

async function resolveScreenSymbols(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly screenId: string; readonly from: string },
): Promise<ResolvedUniverseOutcome> {
  const screen = await db
    .selectFrom("saved_screens")
    .select("query")
    .where("id", "=", input.screenId)
    .where("user_id", "=", input.userId)
    .executeTakeFirst();
  if (screen === undefined) {
    return { kind: "not_found", resource: "screen", id: input.screenId };
  }

  const parsed = screenQuerySchema.safeParse(screen.query);
  if (!parsed.success) {
    const reason = parsed.error.issues[0]?.message ?? "Saved screen query no longer matches schema.";
    return { kind: "invalid_screen", id: input.screenId, reason };
  }
  const parsedQuery = parsed.data;
  const historyAvailable = await hasHistorySnapshotAt(db, input.from);
  if (historyAvailable) {
    const symbols = await runScreenOnHistory(db, parsedQuery, input.from);
    return finalizeUniverse(db, symbols, []);
  }

  const symbols = await runScreenOnLiveSnapshot(db, parsedQuery);
  return finalizeUniverse(db, symbols, [WARNING_SURVIVORSHIP_BIAS]);
}

export async function resolveUniverse(
  db: Kysely<DB>,
  input: ResolveUniverseInput,
): Promise<ResolvedUniverseOutcome> {
  const { universe } = input.spec;
  switch (universe.kind) {
    case "symbol": {
      const target = await findInstrumentMarket(db, universe.symbol);
      if (target !== undefined) assertVnInstrument(target);
      return finalizeUniverse(db, [universe.symbol], []);
    }
    case "watchlist":
      return resolveWatchlistSymbols(db, input.userId, universe.watchlistId);
    case "screen":
      return resolveScreenSymbols(db, {
        userId: input.userId,
        screenId: universe.screenId,
        from: input.spec.from,
      });
  }
}
