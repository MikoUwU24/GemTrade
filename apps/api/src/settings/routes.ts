import {
  DEFAULT_DASHBOARD_LAYOUT,
  problemSchema,
  updateUserSettingsSchema,
  userSettingsSchema,
  type StartPage,
  type UserSettings,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { requireAuth, requireVerifiedUser } from "../auth/session.js";
import { bumpLeaderboardGeneration } from "../leaderboard/queries.js";

export interface SettingsRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

interface SaveUserSettingsInput {
  readonly userId: string;
  readonly publicPerformance: boolean;
  /** Undefined keeps the stored value (clients written before S12 do not send it). */
  readonly startPage?: StartPage;
  readonly now: Date;
}

const HTTP_OK = 200;
const PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  500: problemSchema,
};

async function findUserSettings(db: Kysely<DB>, userId: string): Promise<UserSettings> {
  const row = await db
    .selectFrom("user_settings")
    .select(["public_performance", "start_page"])
    .where("user_id", "=", userId)
    .executeTakeFirst();
  return toUserSettings(row ?? { public_performance: false, start_page: "dashboard" });
}

function toUserSettings(row: { readonly public_performance: boolean; readonly start_page: string }): UserSettings {
  return { publicPerformance: row.public_performance, startPage: row.start_page === "home" ? "home" : "dashboard" };
}

async function saveUserSettings(
  db: Kysely<DB>,
  input: SaveUserSettingsInput,
): Promise<UserSettings> {
  const saved = await db
    .insertInto("user_settings")
    .values({
      user_id: input.userId,
      dashboard_layout: JSON.stringify(DEFAULT_DASHBOARD_LAYOUT),
      public_performance: input.publicPerformance,
      ...(input.startPage === undefined ? {} : { start_page: input.startPage }),
      updated_at: input.now,
    })
    .onConflict((oc) =>
      oc.column("user_id").doUpdateSet({
        public_performance: input.publicPerformance,
        ...(input.startPage === undefined ? {} : { start_page: input.startPage }),
        updated_at: input.now,
      }),
    )
    .returning(["public_performance", "start_page"])
    .executeTakeFirstOrThrow();
  return toUserSettings(saved);
}

export const settingsRoutes: FastifyPluginAsyncZod<SettingsRoutesOptions> = async (
  app,
  { db, redis, clock },
) => {
  app.get(
    "/me/settings",
    {
      schema: {
        summary: "Read the caller's user settings (e.g. opt-in public performance)",
        response: { [HTTP_OK]: userSettingsSchema, ...PROBLEMS },
      },
    },
    async (request) => findUserSettings(db, requireAuth(request).userId),
  );

  app.put(
    "/me/settings",
    {
      preValidation: requireVerifiedUser,
      schema: {
        summary: "Update the caller's user settings without overwriting dashboard layout",
        body: updateUserSettingsSchema,
        response: { [HTTP_OK]: userSettingsSchema, ...PROBLEMS },
      },
    },
    async (request) => {
      const result = await saveUserSettings(db, {
        userId: requireAuth(request).userId,
        publicPerformance: request.body.publicPerformance,
        startPage: request.body.startPage,
        now: clock(),
      });
      await bumpLeaderboardGeneration(redis);
      return result;
    },
  );
};
