import { closeDb, createDb, type DB } from "@gemtrade/db";
import type { Insertable } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ensureBaseAccount } from "./index.js";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const DOMAIN = "ts-cond-orders.example";
const SYMBOL_PREFIX = "TSCO_";
const SYMBOL = `${SYMBOL_PREFIX}VNM`;
const NOW = new Date("2030-01-07T03:00:00.000Z");
const EXPIRES_ON = "2030-01-14";
const TRIGGER_PRICE = 50_000;
const QTY = 100;
const PG_CHECK_VIOLATION = "23514";

const db = createDb(TEST_DATABASE_URL);
let userId = "";
let accountId = "";

type ConditionalInsert = Insertable<DB["conditional_orders"]>;

function baseConditionalRow(clientRequestId: string): ConditionalInsert {
  return {
    account_id: accountId,
    client_request_id: clientRequestId,
    symbol: SYMBOL,
    side: "sell",
    kind: "stop_loss",
    trigger_price: TRIGGER_PRICE,
    order_type: "MKT",
    limit_price: null,
    qty: QTY,
    status: "active",
    created_at: NOW,
    eligible_from: NOW,
    expires_on: EXPIRES_ON,
  };
}

type ConditionalOverrides = Partial<ConditionalInsert>;

async function expectCheckViolation(clientRequestId: string, overrides: ConditionalOverrides): Promise<void> {
  await expect(
    db
      .insertInto("conditional_orders")
      .values({ ...baseConditionalRow(clientRequestId), ...overrides })
      .execute(),
  ).rejects.toMatchObject({ code: PG_CHECK_VIOLATION });
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, SYMBOL_PREFIX);
  userId = await createVerifiedTestUser(db, `u1@${DOMAIN}`);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  const account = await ensureBaseAccount(db, { userId, now: NOW });
  accountId = account.id;
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, SYMBOL_PREFIX);
  await closeDb(db);
});

describe("conditional_orders constraints", () => {
  it("accepts a valid active MKT conditional order", async () => {
    const row = await db
      .insertInto("conditional_orders")
      .values(baseConditionalRow("valid-mkt-1"))
      .returning("id")
      .executeTakeFirstOrThrow();
    expect(row.id).toBeTruthy();
  });

  it("rejects an LO conditional order without limit_price", async () => {
    await expectCheckViolation("lo-no-limit", { order_type: "LO", limit_price: null });
  });

  it("rejects status='triggered' without triggered_order_id", async () => {
    await expectCheckViolation("triggered-no-order", { status: "triggered", triggered_order_id: null });
  });

  it("rejects status='rejected' without reject_code", async () => {
    await expectCheckViolation("rejected-no-code", { status: "rejected", reject_code: null });
  });

  it("rejects status='cancelled' without cancel_reason", async () => {
    await expectCheckViolation("cancelled-no-reason", { status: "cancelled", cancel_reason: null });
  });
});

const S11_NOTIFICATION_TYPES = [
  "calendar_event",
  "conditional_triggered",
  "conditional_rejected",
] as const;

describe("S11 notification constraints", () => {
  it("accepts conditional_triggered, conditional_rejected, and calendar_event notifications", async () => {
    const rows = await db
      .insertInto("notifications")
      .values(
        S11_NOTIFICATION_TYPES.map((type) => ({
          user_id: userId,
          type,
          payload: { symbol: SYMBOL },
          created_at: NOW,
        })),
      )
      .returning("id")
      .execute();
    expect(rows).toHaveLength(S11_NOTIFICATION_TYPES.length);
  });

  it("accepts calendar preference category", async () => {
    await db
      .insertInto("notification_preferences")
      .values({ user_id: userId, category: "calendar", channel: "email", enabled: false })
      .execute();
  });
});
