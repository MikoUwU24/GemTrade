import {
  alertModeSchema,
  alertStatusSchema,
  alertTimeframeSchema,
  conditionSchema,
  type Alert,
  type CreateAlertRequest,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Kysely, Transaction } from "kysely";

export const MAX_ACTIVE_ALERTS = 50;
const ALERT_TTL_DAYS = 90;
const MS_PER_DAY = 86_400_000;
const ALERT_TTL_MS = ALERT_TTL_DAYS * MS_PER_DAY;

export type CreateAlertOutcome =
  | { readonly kind: "ok"; readonly alert: Alert }
  | { readonly kind: "instrument_inactive" }
  | { readonly kind: "limit" };

export type UpdateAlertOutcome =
  | { readonly kind: "ok"; readonly alert: Alert }
  | { readonly kind: "not_found" }
  | { readonly kind: "expired" }
  | { readonly kind: "instrument_inactive" }
  | { readonly kind: "status_conflict" }
  | { readonly kind: "limit" };

export interface AlertReference {
  readonly userId: string;
  readonly id: string;
}

export interface CreateAlertInput {
  readonly userId: string;
  readonly input: CreateAlertRequest;
  readonly tickPrice: boolean;
  readonly now: Date;
}

export interface UpdateAlertStatusInput extends AlertReference {
  readonly status: "active" | "paused";
  readonly now: Date;
}

const ALERT_COLUMNS = [
  "id",
  "symbol",
  "timeframe",
  "condition",
  "mode",
  "cooldown_sec",
  "tick_price",
  "status",
  "note",
  "expires_at",
  "last_fired_at",
  "created_at",
] as const;

interface AlertRow {
  readonly id: string;
  readonly symbol: string;
  readonly timeframe: string;
  readonly condition: unknown;
  readonly mode: string;
  readonly cooldown_sec: number;
  readonly tick_price: boolean;
  readonly status: string;
  readonly note: string | null;
  readonly expires_at: Date;
  readonly last_fired_at: Date | null;
  readonly created_at: Date;
}

function toAlert(row: AlertRow): Alert {
  return {
    id: row.id,
    symbol: row.symbol,
    timeframe: alertTimeframeSchema.parse(row.timeframe),
    condition: conditionSchema.parse(row.condition),
    mode: alertModeSchema.parse(row.mode),
    cooldownSec: row.cooldown_sec,
    tickPrice: row.tick_price,
    status: alertStatusSchema.parse(row.status),
    note: row.note,
    expiresAt: row.expires_at.toISOString(),
    lastFiredAt: row.last_fired_at === null ? null : row.last_fired_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}

async function lockUser(trx: Transaction<DB>, userId: string): Promise<void> {
  await trx.selectFrom("users").select("id").where("id", "=", userId).forUpdate().execute();
}

async function countActiveAlerts(trx: Transaction<DB>, userId: string): Promise<number> {
  const { count } = await trx
    .selectFrom("alerts")
    .select((builder) => builder.fn.countAll<string>().as("count"))
    .where("user_id", "=", userId)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
  return Number(count);
}

export async function listAlerts(db: Kysely<DB>, userId: string): Promise<Alert[]> {
  const rows = await db
    .selectFrom("alerts")
    .select(ALERT_COLUMNS)
    .where("user_id", "=", userId)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .execute();
  return rows.map(toAlert);
}

export async function findAlert(db: Kysely<DB>, ref: AlertReference): Promise<Alert | undefined> {
  const row = await db
    .selectFrom("alerts")
    .select(ALERT_COLUMNS)
    .where("id", "=", ref.id)
    .where("user_id", "=", ref.userId)
    .executeTakeFirst();
  return row === undefined ? undefined : toAlert(row);
}

/** Counts active alerts under a FOR UPDATE lock on the user row so concurrent creates stay <= 50. */
export async function createAlert(db: Kysely<DB>, request: CreateAlertInput): Promise<CreateAlertOutcome> {
  return db.transaction().execute(async (trx): Promise<CreateAlertOutcome> => {
    await lockUser(trx, request.userId);
    const instrument = await trx
      .selectFrom("instruments")
      .select("status")
      .where("symbol", "=", request.input.symbol)
      .executeTakeFirst();
    if (instrument?.status !== "listed") return { kind: "instrument_inactive" };

    if ((await countActiveAlerts(trx, request.userId)) >= MAX_ACTIVE_ALERTS) {
      return { kind: "limit" };
    }

    const expiresAt = new Date(request.now.getTime() + ALERT_TTL_MS);
    const created = await trx
      .insertInto("alerts")
      .values({
        user_id: request.userId,
        symbol: request.input.symbol,
        timeframe: request.input.timeframe,
        condition: JSON.stringify(request.input.condition),
        mode: request.input.mode,
        cooldown_sec: request.input.cooldownSec,
        tick_price: request.tickPrice,
        status: "active",
        note: request.input.note ?? null,
        expires_at: expiresAt,
        created_at: request.now,
        updated_at: request.now,
      })
      .returning(ALERT_COLUMNS)
      .executeTakeFirstOrThrow();

    return { kind: "ok", alert: toAlert(created) };
  });
}

function terminalStatusOutcome(status: string): UpdateAlertOutcome | undefined {
  switch (status) {
    case "expired":
      return { kind: "expired" };
    case "instrument_inactive":
      return { kind: "instrument_inactive" };
    case "fired":
      return { kind: "status_conflict" };
    default:
      return undefined;
  }
}

export async function updateAlertStatus(
  db: Kysely<DB>,
  request: UpdateAlertStatusInput,
): Promise<UpdateAlertOutcome> {
  return db.transaction().execute(async (trx): Promise<UpdateAlertOutcome> => {
    await lockUser(trx, request.userId);
    const current = await trx
      .selectFrom("alerts")
      .select(ALERT_COLUMNS)
      .where("id", "=", request.id)
      .where("user_id", "=", request.userId)
      .executeTakeFirst();
    if (current === undefined) return { kind: "not_found" };

    const terminal = terminalStatusOutcome(current.status);
    if (terminal !== undefined) return terminal;

    if (request.status === "active") {
      if (current.expires_at.getTime() <= request.now.getTime()) return { kind: "expired" };
      if (current.status === "active") return { kind: "ok", alert: toAlert(current) };
      if ((await countActiveAlerts(trx, request.userId)) >= MAX_ACTIVE_ALERTS) {
        return { kind: "limit" };
      }
    } else if (current.status === "paused") {
      return { kind: "ok", alert: toAlert(current) };
    }

    const updated = await trx
      .updateTable("alerts")
      .set({ status: request.status, updated_at: request.now })
      .where("id", "=", request.id)
      .where("user_id", "=", request.userId)
      .returning(ALERT_COLUMNS)
      .executeTakeFirstOrThrow();

    return { kind: "ok", alert: toAlert(updated) };
  });
}

export async function deleteAlert(db: Kysely<DB>, ref: AlertReference): Promise<boolean> {
  const deleted = await db
    .deleteFrom("alerts")
    .where("id", "=", ref.id)
    .where("user_id", "=", ref.userId)
    .returning("id")
    .executeTakeFirst();
  return deleted !== undefined;
}
