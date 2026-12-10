import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensureBaseAccount,
  insertConditionalOrders,
  loadRuleSet,
  postJournal,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMatcher } from "./matcher/matcher.js";
import { silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL, waitUntil } from "./matcher/test-support.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = resolve(HERE, "fixtures/fpt-2026-11-23-1m.json");
const DOMAIN = "wk-replay-cond.example";
const SYMBOL = "WKRC";
const TRADE_DATE = "2026-11-23";
const CREATED_AT = new Date("2026-11-23T02:00:00.000Z"); // 09:00 VN, before the open
const CONT_SINCE_MS = Date.parse("2026-11-23T09:15:00+07:00");
const STOP_TRIGGER = 44_500;
const QTY = 100;
const REDIS_PAIR = 2;
const ID_SLICE = 8;
const BARS_AFTER_TRIGGER = 3;
const REPLAY_TIMEOUT_MS = 60_000;
const SYS_STATE_KEY = "sys:state";
const HOSE_PHASE_FIELD = "phase:HOSE";

type BarTuple = readonly [number, number, number, number, number, number];

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);
let fixture: BarTuple[] = [];

async function xaddBars(stream: string, bars: readonly BarTuple[]): Promise<string> {
  let lastId = "0";
  for (const bar of bars) {
    lastId = (await redis.xadd(stream, "*", "v", "1", "sym", SYMBOL, "b", JSON.stringify(bar), "closed", "true"))!;
  }
  return lastId;
}

async function groupDrained(stream: string, group: string, lastId: string): Promise<boolean> {
  const groups = (await redis.xinfo("GROUPS", stream)) as unknown[][];
  for (const fields of groups) {
    const info = new Map<string, unknown>();
    for (let index = 0; index < fields.length; index += REDIS_PAIR) info.set(String(fields[index]), fields[index + 1]);
    if (info.get("name") === group) return Number(info.get("pending")) === 0 && info.get("last-delivered-id") === lastId;
  }
  return false;
}

/** One matcher process reading `stream` from the start with a new group, until every bar is acked. */
async function replayWithFreshMatcher(stream: string, lastId: string, until: () => Promise<boolean>): Promise<void> {
  const group = `g-${randomUUID()}`;
  const tradeOrders = `test:to:${randomUUID()}`;
  await redis.xgroup("CREATE", stream, group, "0", "MKSTREAM");
  const controller = new AbortController();
  const running = runMatcher(
    {
      db,
      redis,
      subscriber: sub,
      rules: (date) => loadRuleSet(db, date),
      now: () => CREATED_AT,
      marketClockMode: "replay",
      log: silentLog,
      stream,
      group,
      consumer: `replay-cond-${randomUUID().slice(0, ID_SLICE)}`,
      blockMs: 50,
      graceMs: 0,
      channels: { tradeOrders, sysSession: `test:sys:${randomUUID()}` },
    },
    controller.signal,
  );
  try {
    await waitUntil(() => groupDrained(stream, group, lastId), "the matcher to ack every replayed bar");
    await waitUntil(until, "the conditional sell to settle into its final state");
  } finally {
    controller.abort();
    await running;
    await sub.unsubscribe();
  }
}

async function seedHolderWithStopLoss(): Promise<{ userId: string; accountId: string; conditionalId: string }> {
  const userId = await createVerifiedTestUser(db, `holder-${randomUUID().slice(0, ID_SLICE)}@${DOMAIN}`);
  const accountId = (await ensureBaseAccount(db, { userId, now: CREATED_AT })).id;
  await db.transaction().execute((trx) =>
    postJournal(trx, {
      accountId,
      kind: "account_open",
      refType: "account",
      refId: accountId,
      tradingDate: TRADE_DATE,
      occurredAt: CREATED_AT,
      idempotencyKey: `replay-cond-seed:${accountId}`,
      postings: [
        { accountId, bucket: "sec.available", unit: SYMBOL, amount: QTY, availableOn: null },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYMBOL, amount: -QTY, availableOn: null },
      ],
    }),
  );
  const [row] = await db.transaction().execute((trx) =>
    insertConditionalOrders(trx, [
      {
        account_id: accountId,
        client_request_id: `replay-${randomUUID().slice(0, ID_SLICE)}`,
        symbol: SYMBOL,
        kind: "stop_loss",
        trigger_price: STOP_TRIGGER,
        order_type: "MKT",
        qty: QTY,
        created_at: CREATED_AT,
        eligible_from: CREATED_AT,
        expires_on: "2027-01-05",
      },
    ]),
  );
  return { userId, accountId, conditionalId: row!.id };
}

async function conditionalSells(accountId: string) {
  return db
    .selectFrom("orders")
    .select(["id", "status", "filled_qty", "origin", "type"])
    .where("account_id", "=", accountId)
    .where("origin", "=", "conditional")
    .execute();
}

beforeAll(async () => {
  fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as BarTuple[];
  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, SYMBOL);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values({ symbol: SYMBOL, trading_date: TRADE_DATE, ref: 44_900, ceil: 48_000, floor: 41_800, source: "test" })
    .execute();
  await redis.hset(SYS_STATE_KEY, HOSE_PHASE_FIELD, JSON.stringify({ phase: "CONT", ts: CONT_SINCE_MS }));
});

afterAll(async () => {
  await redis.hdel(SYS_STATE_KEY, HOSE_PHASE_FIELD);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, SYMBOL);
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

describe("replay FPT 2026-11-23 with a stop-loss (F-26 sprint demo, BR-138)", () => {
  it("places and fills exactly one conditional sell, also after a matcher restart that replays the trigger bar", async () => {
    const { userId, accountId, conditionalId } = await seedHolderWithStopLoss();
    const triggerIndex = fixture.findIndex(([start, , , low]) => start > CONT_SINCE_MS && low <= STOP_TRIGGER);
    expect(triggerIndex).toBeGreaterThan(0);
    const filledOnce = async () => (await conditionalSells(accountId)).some((order) => order.status === "filled");

    const firstStream = `test:bars:${randomUUID()}`;
    const firstLastId = await xaddBars(firstStream, fixture.slice(0, triggerIndex + BARS_AFTER_TRIGGER));
    await replayWithFreshMatcher(firstStream, firstLastId, filledOnce);

    // Restart: a new process reads the whole day again, trigger bar included.
    const secondStream = `test:bars:${randomUUID()}`;
    const secondLastId = await xaddBars(secondStream, fixture);
    await replayWithFreshMatcher(secondStream, secondLastId, filledOnce);

    const sells = await conditionalSells(accountId);
    expect(sells).toHaveLength(1);
    expect(sells[0]).toMatchObject({ type: "MKT", status: "filled", filled_qty: QTY });
    const conditional = await db.selectFrom("conditional_orders").selectAll().where("id", "=", conditionalId).executeTakeFirstOrThrow();
    expect(conditional).toMatchObject({ status: "triggered", triggered_order_id: sells[0]!.id });
    const notifications = await db
      .selectFrom("notifications")
      .select("type")
      .where("user_id", "=", userId)
      .where("type", "=", "conditional_triggered")
      .execute();
    expect(notifications).toHaveLength(1);
  }, REPLAY_TIMEOUT_MS);
});
