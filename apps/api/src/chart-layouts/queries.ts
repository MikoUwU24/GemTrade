import { CHART_DRAWING_SYMBOLS_MAX, chartLayoutSchema, type ChartLayout, type ChartLayoutResponse } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import type { Kysely, Selectable, Transaction } from "kysely";

type LayoutRow = Selectable<DB["chart_layouts"]>;
interface LayoutKey { readonly userId: string; readonly symbol: string }
interface LayoutWrite extends LayoutKey {
  readonly instrumentSymbol: string;
  readonly expectedVersion: number | null;
  readonly layout: ChartLayout;
  readonly now: Date;
}
type SaveResult =
  | { readonly kind: "saved"; readonly row: LayoutRow }
  | { readonly kind: "conflict"; readonly row: LayoutRow | undefined }
  | { readonly kind: "symbol_limit" };

function layoutQuery(db: Kysely<DB>, { userId, symbol }: LayoutKey) {
  return db.selectFrom("chart_layouts").selectAll().where("user_id", "=", userId).where("symbol", "=", symbol);
}

export function findChartLayout(db: Kysely<DB>, key: LayoutKey): Promise<LayoutRow | undefined> {
  return layoutQuery(db, key).executeTakeFirst();
}

async function reachedDrawingLimit(trx: Transaction<DB>, input: LayoutWrite, row: LayoutRow | undefined): Promise<boolean> {
  if (input.layout.drawings.length === 0 || (row?.drawing_count ?? 0) > 0) return false;
  const { count } = await trx.selectFrom("chart_layouts").select((eb) => eb.fn.countAll<number>().as("count"))
    .where("user_id", "=", input.userId).where("drawing_count", ">", 0).executeTakeFirstOrThrow();
  return Number(count) >= CHART_DRAWING_SYMBOLS_MAX;
}

export function saveChartLayout(db: Kysely<DB>, input: LayoutWrite): Promise<SaveResult> {
  return db.transaction().execute(async (trx) => {
    // One user's edits serialize across symbols, including when neither row exists yet.
    await trx.selectFrom("users").select("id").where("id", "=", input.userId).forUpdate().executeTakeFirstOrThrow();
    const row = await layoutQuery(trx, input).forUpdate().executeTakeFirst();
    if ((row?.version ?? null) !== input.expectedVersion) return { kind: "conflict", row };
    if (await reachedDrawingLimit(trx, input, row)) return { kind: "symbol_limit" };
    const changes = { instrument_symbol: input.instrumentSymbol, version: (row?.version ?? 0) + 1, drawing_count: input.layout.drawings.length,
      layout: JSON.stringify(input.layout), updated_at: input.now };
    const saved = await trx.insertInto("chart_layouts").values({ user_id: input.userId, symbol: input.symbol, ...changes })
      .onConflict((conflict) => conflict.columns(["user_id", "symbol"]).doUpdateSet(changes)).returningAll().executeTakeFirstOrThrow();
    return { kind: "saved", row: saved };
  });
}

export async function layoutResponse(db: Kysely<DB>, row: LayoutRow, instrumentSymbol: string): Promise<ChartLayoutResponse> {
  const layout = chartLayoutSchema.parse(row.layout);
  const latest = layout.drawings.length === 0 ? undefined : await db.selectFrom("adjustment_events").select("ref_date")
    .where("symbol", "=", instrumentSymbol).orderBy("ref_date", "desc").executeTakeFirst();
  const adjustedSince: Record<string, string> = {};
  if (latest) {
    for (const drawing of layout.drawings) {
      if (latest.ref_date > tradingDateOf(new Date(drawing.drawnAt))) adjustedSince[drawing.id] = latest.ref_date;
    }
  }
  return { symbol: row.symbol, version: row.version, layout, adjustedSince };
}
