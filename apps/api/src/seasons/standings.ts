import {
  DELETED_USER_NICKNAME,
  problemSchema,
  type SeasonStandingsResponse,
  seasonStandingsResponseSchema,
  seasonStatus,
  type StandingRow,
  TOP_PUBLIC_RANKS,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { type Kysely, sql } from "kysely";
import { z } from "zod";

import { ProblemError } from "../problem.js";
import { seasonToday } from "./queries.js";

interface StandingsRouteDeps {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const STANDINGS_CACHE_CONTROL = "public, max-age=300";
const STANDINGS_PRIVATE_CACHE_CONTROL = "private, no-store";

const seasonParamsSchema = z.object({ id: z.uuid() });
const standingOrdersParamsSchema = z.object({
  id: z.uuid(),
  rank: z.coerce.number().int(),
});

const publicSeasonOrderSchema = z.strictObject({
  id: z.uuid(),
  symbol: z.string(),
  side: z.string(),
  orderType: z.string(),
  quantity: z.int().positive(),
  filledQuantity: z.int().nonnegative(),
  limitPrice: z.int().nullable(),
  priceScale: z.int().nonnegative(),
  status: z.string(),
  createdAt: z.iso.datetime(),
});

const publicSeasonOrdersResponseSchema = z.object({
  seasonId: z.uuid(),
  rank: z.int().positive(),
  orders: z.array(publicSeasonOrderSchema),
});

type PublicSeasonOrder = z.infer<typeof publicSeasonOrderSchema>;
type PublicSeasonOrdersResponse = z.infer<typeof publicSeasonOrdersResponseSchema>;

async function loadLatestStandingsDate(
  db: Kysely<DB>,
  seasonId: string,
): Promise<string | null> {
  const row = await db
    .selectFrom("season_standings")
    .select((eb) => eb.fn.max("date").as("latest_date"))
    .where("season_id", "=", seasonId)
    .executeTakeFirst();
  return row?.latest_date ?? null;
}

function toStandingRow(row: {
  readonly rank: number | null;
  readonly nickname: string | null;
  readonly twr: string;
  readonly max_drawdown: string;
  readonly fill_count: number;
  readonly eligible: boolean;
}): StandingRow {
  return {
    rank: row.rank,
    nickname: row.nickname ?? DELETED_USER_NICKNAME,
    twr: Number(row.twr),
    maxDrawdown: Number(row.max_drawdown),
    fillCount: row.fill_count,
    eligible: row.eligible,
  };
}

async function getSeasonStandings(
  db: Kysely<DB>,
  input: { readonly seasonId: string; readonly viewerUserId: string | null },
): Promise<SeasonStandingsResponse | undefined> {
  const season = await db
    .selectFrom("seasons")
    .select("id")
    .where("id", "=", input.seasonId)
    .executeTakeFirst();
  if (season === undefined) {
    return undefined;
  }

  const latestDate = await loadLatestStandingsDate(db, input.seasonId);
  if (latestDate === null) {
    return { seasonId: input.seasonId, asOf: null, standings: [], me: null };
  }

  const rows = await db
    .selectFrom("season_standings")
    .leftJoin("users", "users.id", "season_standings.user_id")
    .select([
      "season_standings.user_id",
      "season_standings.rank",
      "users.nickname",
      "season_standings.twr",
      "season_standings.max_drawdown",
      "season_standings.fill_count",
      "season_standings.eligible",
    ])
    .where("season_standings.season_id", "=", input.seasonId)
    .where("season_standings.date", "=", latestDate)
    .orderBy(sql`season_standings.rank ASC NULLS LAST`)
    .orderBy("season_standings.twr", "desc")
    .orderBy("season_standings.max_drawdown", "asc")
    .orderBy("season_standings.user_id", "asc")
    .execute();

  const standings: StandingRow[] = [];
  let me: StandingRow | null = null;
  for (const row of rows) {
    const dto = toStandingRow(row);
    standings.push(dto);
    if (input.viewerUserId !== null && row.user_id === input.viewerUserId) {
      me = dto;
    }
  }

  return { seasonId: input.seasonId, asOf: latestDate, standings, me };
}

async function loadOrdersForAccount(
  db: Kysely<DB>,
  accountId: string,
): Promise<PublicSeasonOrder[]> {
  const orderRows = await db
    .selectFrom("orders")
    .innerJoin("instruments", "instruments.symbol", "orders.symbol")
    .select([
      "orders.id",
      "orders.symbol",
      "orders.side",
      "orders.type",
      "orders.qty",
      "orders.filled_qty",
      "orders.limit_price",
      "instruments.price_scale",
      "orders.status",
      "orders.placed_at",
    ])
    .where("orders.account_id", "=", accountId)
    .orderBy("orders.placed_at", "asc")
    .orderBy("orders.id", "asc")
    .execute();

  return orderRows.map((row) => ({
    id: row.id,
    symbol: row.symbol,
    side: row.side,
    orderType: row.type,
    quantity: row.qty,
    filledQuantity: row.filled_qty,
    limitPrice: row.limit_price,
    priceScale: row.price_scale,
    status: row.status,
    createdAt: row.placed_at.toISOString(),
  }));
}

async function getPublicStandingOrders(
  db: Kysely<DB>,
  input: { readonly seasonId: string; readonly rank: number; readonly now: Date },
): Promise<PublicSeasonOrdersResponse | undefined> {
  if (input.rank < 1 || input.rank > TOP_PUBLIC_RANKS) {
    return undefined;
  }

  const season = await db
    .selectFrom("seasons")
    .select(["market", "starts_on", "ends_on", "cancelled_at"])
    .where("id", "=", input.seasonId)
    .executeTakeFirst();
  if (season === undefined) {
    return undefined;
  }

  const status = seasonStatus(
    {
      startsOn: season.starts_on,
      endsOn: season.ends_on,
      cancelledAt: season.cancelled_at === null ? null : season.cancelled_at.toISOString(),
    },
    seasonToday(season.market, input.now),
  );
  if (status !== "finished") {
    return undefined;
  }

  const latestDate = await loadLatestStandingsDate(db, input.seasonId);
  if (latestDate === null) {
    return undefined;
  }

  const standing = await db
    .selectFrom("season_standings")
    .select("account_id")
    .where("season_id", "=", input.seasonId)
    .where("date", "=", latestDate)
    .where("rank", "=", input.rank)
    .executeTakeFirst();
  if (standing === undefined) {
    return undefined;
  }

  // BR-05: a purged user's account and orders are gone; the anonymised rank stays with no orders.
  const orders = standing.account_id === null ? [] : await loadOrdersForAccount(db, standing.account_id);
  return { seasonId: input.seasonId, rank: input.rank, orders };
}

export function registerPublicStandingsRoutes(
  app: FastifyInstance,
  options: StandingsRouteDeps,
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/seasons/:id/standings",
    {
      schema: {
        params: seasonParamsSchema,
        response: { [HTTP_OK]: seasonStandingsResponseSchema, [HTTP_NOT_FOUND]: problemSchema },
      },
    },
    async (request, reply) => {
      const result = await getSeasonStandings(options.db, {
        seasonId: request.params.id,
        viewerUserId: request.auth?.userId ?? null,
      });
      if (result === undefined) {
        throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Season ${request.params.id} not found.`);
      }
      reply.header("Vary", "Cookie");
      reply.header("Cache-Control", request.auth === null ? STANDINGS_CACHE_CONTROL : STANDINGS_PRIVATE_CACHE_CONTROL);
      return result;
    },
  );

  typed.get(
    "/seasons/:id/standings/:rank/orders",
    {
      schema: {
        params: standingOrdersParamsSchema,
        response: { [HTTP_OK]: publicSeasonOrdersResponseSchema, [HTTP_NOT_FOUND]: problemSchema },
      },
    },
    async (request) => {
      const result = await getPublicStandingOrders(options.db, {
        seasonId: request.params.id,
        rank: request.params.rank,
        now: options.clock(),
      });
      if (result === undefined) {
        throw new ProblemError(HTTP_NOT_FOUND, "NOT_FOUND", `Orders for season ${request.params.id} rank ${String(request.params.rank)} are not available.`);
      }
      return result;
    },
  );
}
