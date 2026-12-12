import {
  boardColumnsSchema,
  DEFAULT_DASHBOARD_LAYOUT,
  problemSchema,
  updateUserSettingsSchema,
  userSettingsSchema,
  type UpdateUserSettings,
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
  /** Every undefined field keeps the stored value: older clients and single-purpose saves send a subset. */
  readonly changes: UpdateUserSettings;
  readonly now: Date;
}

const SETTINGS_COLUMNS = ["public_performance", "start_page", "board_columns", "onboarding_done"] as const;

interface SettingsRow {
  readonly public_performance: boolean;
  readonly start_page: string;
  readonly board_columns: unknown;
  readonly onboarding_done: boolean;
}

const DEFAULT_ROW: SettingsRow = { public_performance: false, start_page: "dashboard", board_columns: null, onboarding_done: false };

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
    .select(SETTINGS_COLUMNS)
    .where("user_id", "=", userId)
    .executeTakeFirst();
  return toUserSettings(row ?? DEFAULT_ROW);
}

function toUserSettings(row: SettingsRow): UserSettings {
  return userSettingsSchema.parse({
    publicPerformance: row.public_performance,
    startPage: row.start_page,
    // A layout saved before a column id was removed falls back to the default instead of a 500.
    boardColumns: boardColumnsSchema.nullable().catch(null).parse(row.board_columns),
    onboardingDone: row.onboarding_done,
  });
}

function changedColumns(changes: UpdateUserSettings) {
  return {
    ...(changes.publicPerformance === undefined ? {} : { public_performance: changes.publicPerformance }),
    ...(changes.startPage === undefined ? {} : { start_page: changes.startPage }),
    ...(changes.boardColumns === undefined
      ? {}
      : { board_columns: changes.boardColumns === null ? null : JSON.stringify(changes.boardColumns) }),
    ...(changes.onboardingDone === undefined ? {} : { onboarding_done: changes.onboardingDone }),
  };
}

async function saveUserSettings(
  db: Kysely<DB>,
  input: SaveUserSettingsInput,
): Promise<UserSettings> {
  const changes = changedColumns(input.changes);
  const saved = await db
    .insertInto("user_settings")
    .values({
      user_id: input.userId,
      dashboard_layout: JSON.stringify(DEFAULT_DASHBOARD_LAYOUT),
      ...changes,
      updated_at: input.now,
    })
    .onConflict((oc) => oc.column("user_id").doUpdateSet({ ...changes, updated_at: input.now }))
    .returning(SETTINGS_COLUMNS)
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
      const result = await saveUserSettings(db, { userId: requireAuth(request).userId, changes: request.body, now: clock() });
      // Only the opt-in changes leaderboard membership; layout and tour saves leave its cache alone.
      if (request.body.publicPerformance !== undefined) await bumpLeaderboardGeneration(redis);
      return result;
    },
  );
};
