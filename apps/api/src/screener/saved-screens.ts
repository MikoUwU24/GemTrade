import {
  SAVED_SCREENS_MAX,
  screenQuerySchema,
  type SavedScreen,
  type SavedScreenWrite,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Kysely, Transaction } from "kysely";
import type { ZodError } from "zod";

const PG_UNIQUE_VIOLATION = "23505";

const SAVED_SCREEN_COLUMNS = [
  "id",
  "name",
  "query",
  "notify_on_change",
  "created_at",
  "updated_at",
] as const;

export interface SavedScreenReference {
  readonly userId: string;
  readonly id: string;
}

export interface CreateSavedScreenInput {
  readonly userId: string;
  readonly write: SavedScreenWrite;
  readonly now: Date;
}

export interface UpdateSavedScreenInput extends SavedScreenReference {
  readonly write: SavedScreenWrite;
  readonly now: Date;
}

export type CreateSavedScreenOutcome =
  | { readonly kind: "ok"; readonly screen: SavedScreen }
  | { readonly kind: "limit" }
  | { readonly kind: "name_taken" };

export type UpdateSavedScreenOutcome =
  | { readonly kind: "ok"; readonly screen: SavedScreen }
  | { readonly kind: "not_found" }
  | { readonly kind: "name_taken" };

interface SavedScreenRow {
  readonly id: string;
  readonly name: string;
  readonly query: unknown;
  readonly notify_on_change: boolean;
  readonly created_at: Date;
  readonly updated_at: Date;
}

function formatInvalidQueryReason(error: ZodError): string {
  const firstIssue = error.issues[0];
  if (firstIssue === undefined) return "Saved query does not match the current schema.";
  const path = firstIssue.path.length > 0 ? `${firstIssue.path.join(".")}: ` : "";
  return `${path}${firstIssue.message}`;
}

function toSavedScreen(row: SavedScreenRow): SavedScreen {
  const parsed = screenQuerySchema.safeParse(row.query);
  return {
    id: row.id,
    name: row.name,
    query: parsed.success ? parsed.data : null,
    invalidReason: parsed.success ? null : formatInvalidQueryReason(parsed.error),
    notifyOnChange: row.notify_on_change,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === PG_UNIQUE_VIOLATION
  );
}

async function lockUser(trx: Transaction<DB>, userId: string): Promise<void> {
  await trx.selectFrom("users").select("id").where("id", "=", userId).forUpdate().execute();
}

async function countSavedScreens(trx: Transaction<DB>, userId: string): Promise<number> {
  const { count } = await trx
    .selectFrom("saved_screens")
    .select((builder) => builder.fn.countAll<string>().as("count"))
    .where("user_id", "=", userId)
    .executeTakeFirstOrThrow();
  return Number(count);
}

export async function listSavedScreens(db: Kysely<DB>, userId: string): Promise<SavedScreen[]> {
  const rows = await db
    .selectFrom("saved_screens")
    .select(SAVED_SCREEN_COLUMNS)
    .where("user_id", "=", userId)
    .orderBy("updated_at", "desc")
    .orderBy("id", "desc")
    .execute();
  return rows.map(toSavedScreen);
}

export async function findSavedScreen(
  db: Kysely<DB>,
  reference: SavedScreenReference,
): Promise<SavedScreen | undefined> {
  const row = await db
    .selectFrom("saved_screens")
    .select(SAVED_SCREEN_COLUMNS)
    .where("id", "=", reference.id)
    .where("user_id", "=", reference.userId)
    .executeTakeFirst();
  return row === undefined ? undefined : toSavedScreen(row);
}

/** Counts saved screens under a FOR UPDATE lock on the user row so concurrent creates stay <= 20. */
export async function createSavedScreen(
  db: Kysely<DB>,
  request: CreateSavedScreenInput,
): Promise<CreateSavedScreenOutcome> {
  try {
    return await db.transaction().execute(async (trx): Promise<CreateSavedScreenOutcome> => {
      await lockUser(trx, request.userId);
      if ((await countSavedScreens(trx, request.userId)) >= SAVED_SCREENS_MAX) {
        return { kind: "limit" };
      }
      const created = await trx
        .insertInto("saved_screens")
        .values({
          user_id: request.userId,
          name: request.write.name,
          query: JSON.stringify(request.write.query),
          notify_on_change: request.write.notifyOnChange,
          created_at: request.now,
          updated_at: request.now,
        })
        .returning(SAVED_SCREEN_COLUMNS)
        .executeTakeFirstOrThrow();
      return { kind: "ok", screen: toSavedScreen(created) };
    });
  } catch (error: unknown) {
    if (isUniqueViolation(error)) return { kind: "name_taken" };
    throw error;
  }
}

export async function updateSavedScreen(
  db: Kysely<DB>,
  request: UpdateSavedScreenInput,
): Promise<UpdateSavedScreenOutcome> {
  try {
    const updated = await db
      .updateTable("saved_screens")
      .set({
        name: request.write.name,
        query: JSON.stringify(request.write.query),
        notify_on_change: request.write.notifyOnChange,
        updated_at: request.now,
      })
      .where("id", "=", request.id)
      .where("user_id", "=", request.userId)
      .returning(SAVED_SCREEN_COLUMNS)
      .executeTakeFirst();
    return updated === undefined
      ? { kind: "not_found" }
      : { kind: "ok", screen: toSavedScreen(updated) };
  } catch (error: unknown) {
    if (isUniqueViolation(error)) return { kind: "name_taken" };
    throw error;
  }
}

export async function deleteSavedScreen(
  db: Kysely<DB>,
  reference: SavedScreenReference,
): Promise<boolean> {
  const deleted = await db
    .deleteFrom("saved_screens")
    .where("id", "=", reference.id)
    .where("user_id", "=", reference.userId)
    .returning("id")
    .executeTakeFirst();
  return deleted !== undefined;
}
