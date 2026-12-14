import {
  MAX_WATCHLISTS,
  currencySchema,
  marketSchema,
  type Watchlist,
  type WatchlistWrite,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

export type WatchlistOutcome =
  | { readonly kind: "ok"; readonly watchlist: Watchlist }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict"; readonly currentVersion: number }
  | { readonly kind: "unknown_symbols"; readonly symbols: readonly string[] }
  | { readonly kind: "limit" };

export type DeleteOutcome =
  | { readonly kind: "ok"; readonly id: string; readonly version: number }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict"; readonly currentVersion: number };

export interface WatchlistReference {
  readonly userId: string;
  readonly id: string;
}

export interface ReplaceRequest extends WatchlistReference {
  readonly version: number;
  readonly write: WatchlistWrite;
  readonly now: Date;
}

export interface CreateRequest {
  readonly userId: string;
  readonly write: WatchlistWrite;
  readonly now: Date;
}

async function loadItems(db: Kysely<DB>, watchlistIds: readonly string[]) {
  if (watchlistIds.length === 0) return [];
  return db
    .selectFrom("watchlist_items as item")
    .innerJoin("instruments as instrument", "instrument.symbol", "item.symbol")
    .select([
      "item.watchlist_id",
      "item.symbol",
      "item.position",
      "instrument.status",
      "instrument.market",
      "instrument.currency",
      "instrument.price_scale",
    ])
    .where("item.watchlist_id", "in", watchlistIds)
    .orderBy("item.position")
    .execute();
}

async function loadWatchlistRows(db: Kysely<DB>, userId: string, id?: string): Promise<Watchlist[]> {
  let query = db
    .selectFrom("watchlists")
    .select(["id", "name", "version"])
    .where("user_id", "=", userId)
    .orderBy("created_at")
    .orderBy("id");
  if (id !== undefined) query = query.where("id", "=", id);
  const lists = await query.execute();
  const items = await loadItems(
    db,
    lists.map((list) => list.id),
  );
  return lists.map((list) => ({
    ...list,
    items: items
      .filter((item) => item.watchlist_id === list.id)
      .map((item) => ({
        symbol: item.symbol,
        position: item.position,
        tradable: item.status === "listed",
        market: marketSchema.parse(item.market),
        currency: currencySchema.parse(item.currency),
        priceScale: item.price_scale,
      })),
  }));
}

export function listWatchlists(db: Kysely<DB>, userId: string): Promise<Watchlist[]> {
  return loadWatchlistRows(db, userId);
}

export async function findWatchlist(db: Kysely<DB>, ref: WatchlistReference): Promise<Watchlist | undefined> {
  const [watchlist] = await loadWatchlistRows(db, ref.userId, ref.id);
  return watchlist;
}

async function findUnknownSymbols(db: Kysely<DB>, symbols: readonly string[]): Promise<string[]> {
  if (symbols.length === 0) return [];
  const known = await db.selectFrom("instruments").select("symbol").where("symbol", "in", symbols).execute();
  const knownSymbols = new Set(known.map((row) => row.symbol));
  return symbols.filter((symbol) => !knownSymbols.has(symbol));
}

async function insertItems(db: Kysely<DB>, watchlistId: string, symbols: readonly string[]): Promise<void> {
  if (symbols.length === 0) return;
  await db
    .insertInto("watchlist_items")
    .values(symbols.map((symbol, position) => ({ watchlist_id: watchlistId, symbol, position })))
    .execute();
}

/** The 10-list cap is counted under a row lock on the user so concurrent POSTs cannot both pass it. */
export async function createWatchlist(db: Kysely<DB>, request: CreateRequest): Promise<WatchlistOutcome> {
  return db.transaction().execute(async (trx): Promise<WatchlistOutcome> => {
    await trx.selectFrom("users").select("id").where("id", "=", request.userId).forUpdate().execute();
    const unknown = await findUnknownSymbols(trx, request.write.symbols);
    if (unknown.length > 0) return { kind: "unknown_symbols", symbols: unknown };
    const { count } = await trx
      .selectFrom("watchlists")
      .select((builder) => builder.fn.countAll<string>().as("count"))
      .where("user_id", "=", request.userId)
      .executeTakeFirstOrThrow();
    if (Number(count) >= MAX_WATCHLISTS) return { kind: "limit" };
    const created = await trx
      .insertInto("watchlists")
      .values({
        user_id: request.userId,
        name: request.write.name,
        created_at: request.now,
        updated_at: request.now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await insertItems(trx, created.id, request.write.symbols);
    const watchlist = await findWatchlist(trx, { userId: request.userId, id: created.id });
    if (watchlist === undefined) throw new Error(`Watchlist ${created.id} vanished inside its creating transaction`);
    return { kind: "ok", watchlist };
  });
}

async function diagnoseMiss(db: Kysely<DB>, ref: WatchlistReference) {
  const current = await db
    .selectFrom("watchlists")
    .select("version")
    .where("id", "=", ref.id)
    .where("user_id", "=", ref.userId)
    .executeTakeFirst();
  return current === undefined
    ? ({ kind: "not_found" } as const)
    : ({ kind: "conflict", currentVersion: current.version } as const);
}

export async function replaceWatchlist(db: Kysely<DB>, request: ReplaceRequest): Promise<WatchlistOutcome> {
  return db.transaction().execute(async (trx): Promise<WatchlistOutcome> => {
    const unknown = await findUnknownSymbols(trx, request.write.symbols);
    if (unknown.length > 0) return { kind: "unknown_symbols", symbols: unknown };
    // Compare-and-swap: a concurrent writer holds the row lock, and once it commits this
    // re-evaluates `version = $2` against the new row, so exactly one of two racing PUTs wins.
    const updated = await trx
      .updateTable("watchlists")
      .set((builder) => ({
        name: request.write.name,
        version: builder("version", "+", 1),
        updated_at: request.now,
      }))
      .where("id", "=", request.id)
      .where("user_id", "=", request.userId)
      .where("version", "=", request.version)
      .returning("id")
      .executeTakeFirst();
    if (updated === undefined) return diagnoseMiss(trx, request);
    await trx.deleteFrom("watchlist_items").where("watchlist_id", "=", request.id).execute();
    await insertItems(trx, request.id, request.write.symbols);
    const watchlist = await findWatchlist(trx, request);
    if (watchlist === undefined) throw new Error(`Watchlist ${request.id} vanished inside its updating transaction`);
    return { kind: "ok", watchlist };
  });
}

export async function deleteWatchlist(
  db: Kysely<DB>,
  request: WatchlistReference & { readonly version: number },
): Promise<DeleteOutcome> {
  const deleted = await db
    .deleteFrom("watchlists")
    .where("id", "=", request.id)
    .where("user_id", "=", request.userId)
    .where("version", "=", request.version)
    .returning(["id", "version"])
    .executeTakeFirst();
  if (deleted !== undefined) return { kind: "ok", id: deleted.id, version: deleted.version };
  return diagnoseMiss(db, request);
}
