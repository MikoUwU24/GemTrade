import {
  DEFAULT_DASHBOARD_LAYOUT,
  dashboardLayoutSchema,
  problemSchema,
  type DashboardLayout,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";

export interface DashboardRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

interface SaveLayoutInput {
  readonly userId: string;
  readonly layout: DashboardLayout;
  readonly now: Date;
}

const PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  500: problemSchema,
};

async function findDashboardLayout(db: Kysely<DB>, userId: string): Promise<DashboardLayout> {
  const row = await db
    .selectFrom("user_settings")
    .select("dashboard_layout")
    .where("user_id", "=", userId)
    .executeTakeFirst();
  if (row === undefined) return DEFAULT_DASHBOARD_LAYOUT;
  return dashboardLayoutSchema.parse(row.dashboard_layout);
}

async function saveDashboardLayout(db: Kysely<DB>, input: SaveLayoutInput): Promise<DashboardLayout> {
  const serialized = JSON.stringify(input.layout);
  const saved = await db
    .insertInto("user_settings")
    .values({
      user_id: input.userId,
      dashboard_layout: serialized,
      updated_at: input.now,
    })
    .onConflict((oc) =>
      oc.column("user_id").doUpdateSet({
        dashboard_layout: serialized,
        updated_at: input.now,
      }),
    )
    .returning("dashboard_layout")
    .executeTakeFirstOrThrow();
  return dashboardLayoutSchema.parse(saved.dashboard_layout);
}

export const dashboardRoutes: FastifyPluginAsyncZod<DashboardRoutesOptions> = async (
  app,
  { db, clock },
) => {
  // preValidation, so unauthenticated/unverified callers get 401/403 before body validation can answer 400.
  app.addHook("preValidation", requireVerifiedUser);

  app.get(
    "/dashboard/layout",
    {
      schema: {
        summary: "Read the caller's dashboard widget layout, or the default layout if unset",
        response: { 200: dashboardLayoutSchema, ...PROBLEMS },
      },
    },
    async (request) => findDashboardLayout(db, requireAuth(request).userId),
  );

  app.put(
    "/dashboard/layout",
    {
      schema: {
        summary: "Save the caller's dashboard widget layout",
        body: dashboardLayoutSchema,
        response: { 200: dashboardLayoutSchema, ...PROBLEMS },
      },
    },
    async (request) =>
      saveDashboardLayout(db, {
        userId: requireAuth(request).userId,
        layout: request.body,
        now: clock(),
      }),
  );
};
