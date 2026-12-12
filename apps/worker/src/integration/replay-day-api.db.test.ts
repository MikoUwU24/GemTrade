import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { TRADE_ORDERS_CHANNEL } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import { createVerifiedTestUser, deleteTestUsers } from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, expect, it } from "vitest";

import { TEST_DATABASE_URL, waitUntil } from "../matcher/test-support.js";
import { freePort, REPLAY_SHIFT_DAYS, type RunningProcess, shiftBarMs, startProcess } from "./processes.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../../..");
const FIXTURE_PATH = resolve(HERE, "../fixtures/fpt-2026-11-23-1m.json");
const SYS_SESSION_CHANNEL = "sys:session";
const SYS_STATE_KEY = "sys:state";
const P38_VALKEY_DB = 12;
const P38_VALKEY_URL = (() => {
  const url = new URL(process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15");
  url.pathname = `/${P38_VALKEY_DB}`;
  return url.toString();
})();
const APP_ORIGIN = "http://localhost:5199";
const EMAIL_ID_LEN = 8;
const TEST_EMAIL = `p38-${randomUUID().slice(0, EMAIL_ID_LEN)}@p38.test`;
const DAY_D = "2030-01-07";
const DAY_D1 = "2030-01-08";
const DAY_D2 = "2030-01-09";
const DAY_D3 = "2030-01-10";
const DAY_D4 = "2030-01-11";
const VN_UTC_OFFSET_HOURS = 7;
const MS_PER_HOUR = 3_600_000;
const VN_OFFSET_MS = VN_UTC_OFFSET_HOURS * MS_PER_HOUR;
const TOKEN_BYTES = 24;
const JOBS_TOKEN_BYTES = 24;
const EXPECTED_SHIFT_DAYS = 1141;
const SYS_SESSION_SUBSCRIBERS = 2;
const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_UNPROCESSABLE = 422;
const HOOK_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 15_000;
const FPT_DIVIDEND = 1000;
// Test-owned symbol: the dividend job credits every holder of the symbol, so sharing FPT with
// other suites' leftovers would change both the payout and the job counts.
const SYMBOL = "S6P38";
const BUY_LIMIT = 44_500;
const SELL_D1_LIMIT = 45_000;
const SELL_D2_LIMIT = 46_000;
const QTY_100 = 100;
const FINAL_CASH = 1_000_231_825;
const REF_D = { ref: 44_900, ceil: 48_000, floor: 41_800 };
const REF_D2 = { ref: 46_850, ceil: 50_100, floor: 43_600 };
const D2_BAR_OPEN = 45_900;
const D2_BAR_HIGH = 46_100;
const D2_BAR_LOW = 45_850;
const D2_BAR_CLOSE = 46_050;
const D2_BAR_VOL = 5_000;

type BarTuple = readonly [number, number, number, number, number, number];

function vnTimeMs(isoLocal: string): number {
  const [datePart, timePart] = isoLocal.split(" ");
  return Date.parse(`${datePart}T${timePart}:00Z`) - VN_OFFSET_MS;
}

const rawBars = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as BarTuple[];
const shiftedBars: readonly BarTuple[] = rawBars.map(
  ([start, o, h, l, c, v]) => [shiftBarMs(start), o, h, l, c, v] as const,
);

let db: Kysely<DB>;
let redis: Redis;
let apiProc: RunningProcess;
let workerProc: RunningProcess;
let apiBaseUrl = "";
let jobsBaseUrl = "";
let jobsToken = "";
let sessionCookie = "";
let baseAccountId = "";
let dividendActionId = 0;

async function waitForSubscribers(channel: string, minCount: number): Promise<void> {
  await waitUntil(async () => {
    const reply = (await redis.pubsub("NUMSUB", channel)) as [string, number];
    return Number(reply[1]) >= minCount;
  }, `${minCount} subscriber(s) on ${channel}`);
}

async function publishClock(isoUtc: string): Promise<void> {
  const ts = Date.parse(isoUtc);
  await redis.publish(SYS_SESSION_CHANNEL, JSON.stringify({ v: 1, kind: "clock", ts }));
}

async function setPhase(market: string, phase: string): Promise<void> {
  await redis.hset(SYS_STATE_KEY, `phase:${market}`, JSON.stringify({ phase }));
}

async function apiRequest<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ readonly status: number; readonly data: T }> {
  const headers: Record<string, string> = { Cookie: `gt_session=${sessionCookie}` };
  if (method !== "GET") headers["Origin"] = APP_ORIGIN;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${apiBaseUrl}/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function runJob(name: string, tradingDate: string): Promise<{
  readonly job: string;
  readonly tradingDate: string;
  readonly status: string;
  readonly rows: number;
  readonly detail: Record<string, unknown>;
}> {
  const res = await fetch(`${jobsBaseUrl}/internal/jobs/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jobsToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ tradingDate }),
  });
  expect(res.status).toBe(HTTP_OK);
  return (await res.json()) as {
    readonly job: string;
    readonly tradingDate: string;
    readonly status: string;
    readonly rows: number;
    readonly detail: Record<string, unknown>;
  };
}

async function xaddBars(bars: readonly BarTuple[]): Promise<void> {
  const pipeline = redis.pipeline();
  for (const bar of bars) {
    pipeline.xadd("md:bars:1m", "*", "v", "1", "sym", SYMBOL, "b", JSON.stringify(bar), "closed", "true");
  }
  await pipeline.exec();
}

async function seedMarketFixtures(): Promise<void> {
  await removeSymbolFixtures();
  await db
    .insertInto("instruments")
    .values({ symbol: SYMBOL, exchange: "HOSE", name: "P3.8 replay stock", kind: "stock", status: "listed", price_scale: 0 })
    .execute();
  for (const day of [DAY_D, DAY_D1, DAY_D2, DAY_D3, DAY_D4]) {
    await db
      .insertInto("trading_calendar")
      .values({ market: "vn", date: day, is_trading_day: true, source: "test" })
      .onConflict((oc) => oc.columns(["market", "date"]).doUpdateSet({ is_trading_day: true }))
      .execute();
  }
  for (const [day, ref] of [[DAY_D, REF_D], [DAY_D1, REF_D], [DAY_D2, REF_D2]] as const) {
    await db
      .insertInto("reference_prices")
      .values({ symbol: SYMBOL, trading_date: day, ...ref, source: "test" })
      .onConflict((oc) => oc.columns(["symbol", "trading_date"]).doUpdateSet(ref))
      .execute();
  }
  const action = await db
    .insertInto("corporate_actions")
    .values({
      symbol: SYMBOL, kind: "cash_dividend", ex_date: DAY_D2, record_date: DAY_D2,
      payment_date: DAY_D4, cash_per_share: FPT_DIVIDEND, source: "manual", status: "manual",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  dividendActionId = action.id;
}

async function removeSymbolFixtures(): Promise<void> {
  await db.deleteFrom("corporate_actions").where("symbol", "=", SYMBOL).execute();
  await db.deleteFrom("reference_prices").where("symbol", "=", SYMBOL).execute();
  await db.deleteFrom("instruments").where("symbol", "=", SYMBOL).execute();
}

async function dividendJournalCount(): Promise<number> {
  const rows = await db
    .selectFrom("ledger_journals")
    .select("id")
    .where("idempotency_key", "=", `ca:${String(dividendActionId)}:${baseAccountId}`)
    .execute();
  return rows.length;
}

async function dividendAppliedAt(): Promise<Date | null> {
  const row = await db
    .selectFrom("corporate_actions")
    .select("applied_at")
    .where("id", "=", dividendActionId)
    .executeTakeFirstOrThrow();
  return row.applied_at;
}

async function seedUserSession(): Promise<void> {
  const userId = await createVerifiedTestUser(db, TEST_EMAIL);
  sessionCookie = randomBytes(TOKEN_BYTES).toString("base64url");
  const tokenHash = createHash("sha256").update(sessionCookie).digest("hex");
  await db.insertInto("sessions").values({ user_id: userId, token_hash: tokenHash }).execute();
}

async function startServices(): Promise<void> {
  const [apiPort, jobsPort] = await Promise.all([freePort(), freePort()]);
  apiBaseUrl = `http://127.0.0.1:${apiPort}`;
  jobsBaseUrl = `http://127.0.0.1:${jobsPort}`;
  jobsToken = randomBytes(JOBS_TOKEN_BYTES).toString("hex");

  apiProc = await startProcess({
    name: "api",
    script: resolve(REPO_ROOT, "apps/api/dist/server.js"),
    readyUrl: `${apiBaseUrl}/api/v1/openapi.json`,
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      VALKEY_URL: P38_VALKEY_URL,
      API_PORT: String(apiPort),
      APP_ORIGIN,
      MARKET_CLOCK: "replay",
      NOTIFY_LINK_SECRET: jobsToken,
    },
  });
  workerProc = await startProcess({
    name: "worker",
    script: resolve(REPO_ROOT, "apps/worker/dist/main.js"),
    readyUrl: `${jobsBaseUrl}/healthz`,
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      VALKEY_URL: P38_VALKEY_URL,
      MARKET_CLOCK: "replay",
      WORKER_ROLES: "matcher,eod",
      WORKER_CONSUMER: "p38",
      INTERNAL_JOBS_HOST: "127.0.0.1",
      INTERNAL_JOBS_PORT: String(jobsPort),
      INTERNAL_JOBS_TOKEN: jobsToken,
    },
  });
  await waitForSubscribers(SYS_SESSION_CHANNEL, SYS_SESSION_SUBSCRIBERS);
  await waitForSubscribers(TRADE_ORDERS_CHANNEL, 1);
}

beforeAll(async () => {
  expect(REPLAY_SHIFT_DAYS).toBe(EXPECTED_SHIFT_DAYS);
  db = createDb(TEST_DATABASE_URL);
  redis = new Redis(P38_VALKEY_URL);
  await seedMarketFixtures();
  await seedUserSession();
  await startServices();
  const accountsResponse = await apiRequest<{ accounts: Array<{ id: string; kind: string }> }>("GET", "/accounts");
  expect(accountsResponse.status).toBe(HTTP_OK);
  baseAccountId = accountsResponse.data.accounts.find((a) => a.kind === "base")!.id;
}, HOOK_TIMEOUT_MS);

afterAll(async () => {
  await workerProc?.stop();
  await apiProc?.stop();
  await deleteTestUsers(db, "p38.test");
  await removeSymbolFixtures();
  await db.deleteFrom("trading_calendar").where("date", ">=", DAY_D).where("date", "<=", DAY_D4).execute();
  await redis?.del("md:bars:1m", SYS_STATE_KEY);
  await redis?.quit();
  await closeDb(db);
});

it("D: an API LO buy fills on the first touching bar; selling at once is refused (T+2)", async () => {
  const expectedBar = shiftedBars.find(([start, , , low]) => start >= vnTimeMs("2030-01-07 09:21") && low <= BUY_LIMIT)!;
  await publishClock("2030-01-07T02:20:30Z");
  await setPhase("HOSE", "CONT");

  const buy = await apiRequest<{ id: string }>("POST", `/accounts/${baseAccountId}/orders`, {
    clientOrderId: "p38-buy", symbol: SYMBOL, side: "buy", type: "LO", quantity: QTY_100, limitPrice: BUY_LIMIT,
  });
  expect(buy.status).toBe(HTTP_CREATED);

  await xaddBars(shiftedBars);
  await waitUntil(async () => {
    const order = await apiRequest<{ status: string }>("GET", `/accounts/${baseAccountId}/orders/${buy.data.id}`);
    return order.data.status === "filled";
  }, "buy filled");

  const filledOrder = await apiRequest<{
    fills: Array<{ barTs: string; quantity: number; price: number; fee: number; tax: number }>;
  }>("GET", `/accounts/${baseAccountId}/orders/${buy.data.id}`);
  expect(filledOrder.data.fills).toEqual([
    { barTs: new Date(expectedBar[0]).toISOString(), quantity: QTY_100, price: BUY_LIMIT, fee: 6675, tax: 0 },
  ]);

  const sellAtOnce = await apiRequest<{ code: string }>("POST", `/accounts/${baseAccountId}/orders`, {
    clientOrderId: "p38-s0", symbol: SYMBOL, side: "sell", type: "LO", quantity: QTY_100, limitPrice: SELL_D1_LIMIT,
  });
  expect(sellAtOnce.status).toBe(HTTP_UNPROCESSABLE);
  expect(sellAtOnce.data.code).toBe("ORDER_POSITION_INSUFFICIENT");

  const detail = await apiRequest<{ cash: { available: number; held: number } }>("GET", `/accounts/${baseAccountId}`);
  expect(detail.data.cash).toEqual({ available: 995_543_325, held: 0 });
}, TEST_TIMEOUT_MS);

it("D+1: settle-t2 posts nothing; the sell is still refused", async () => {
  expect(await runJob("settle-t2", DAY_D1)).toMatchObject({ status: "success" });
  await publishClock("2030-01-08T02:00:00Z");
  const sellD1 = await apiRequest<{ code: string }>("POST", `/accounts/${baseAccountId}/orders`, {
    clientOrderId: "p38-s1", symbol: SYMBOL, side: "sell", type: "LO", quantity: QTY_100, limitPrice: SELL_D1_LIMIT,
  });
  expect(sellD1.status).toBe(HTTP_UNPROCESSABLE);
  expect(sellD1.data.code).toBe("ORDER_POSITION_INSUFFICIENT");
});

it("D+2: settlement makes 100 FPT sellable; apply-corporate-actions waits for the payment date; the sell fills", async () => {
  await publishClock("2030-01-09T02:00:00Z");
  await waitUntil(async () => {
    const detail = await apiRequest<{ positions: Array<{ symbol: string; available: number }> }>("GET", `/accounts/${baseAccountId}`);
    return detail.data.positions.find((p) => p.symbol === SYMBOL)?.available === QTY_100;
  }, "FPT settled");

  expect(await runJob("settle-t2", DAY_D2)).toMatchObject({ status: "success" });
  await runJob("apply-corporate-actions", DAY_D2);
  expect(await dividendJournalCount()).toBe(0);
  expect(await dividendAppliedAt()).toBeNull();

  await publishClock("2030-01-09T03:00:30Z");
  const sell = await apiRequest<{ id: string }>("POST", `/accounts/${baseAccountId}/orders`, {
    clientOrderId: "p38-sell", symbol: SYMBOL, side: "sell", type: "LO", quantity: QTY_100, limitPrice: SELL_D2_LIMIT,
  });
  expect(sell.status).toBe(HTTP_CREATED);

  await xaddBars([[vnTimeMs("2030-01-09 10:01"), D2_BAR_OPEN, D2_BAR_HIGH, D2_BAR_LOW, D2_BAR_CLOSE, D2_BAR_VOL]]);
  await waitUntil(async () => {
    const order = await apiRequest<{ status: string }>("GET", `/accounts/${baseAccountId}/orders/${sell.data.id}`);
    return order.data.status === "filled";
  }, "sell filled");

  const detail = await apiRequest<{ cash: { available: number; held: number } }>("GET", `/accounts/${baseAccountId}`);
  expect(detail.data.cash).toEqual({ available: 1_000_131_825, held: 0 });
}, TEST_TIMEOUT_MS);

it("D+4: the cash dividend arrives on 2030-01-11, not on 2030-01-10, once", async () => {
  await runJob("apply-corporate-actions", DAY_D3);
  expect(await dividendJournalCount()).toBe(0);
  await runJob("apply-corporate-actions", DAY_D4);
  expect(await dividendJournalCount()).toBe(1);
  expect(await dividendAppliedAt()).not.toBeNull();

  const detail = await apiRequest<{ cash: { available: number } }>("GET", `/accounts/${baseAccountId}`);
  expect(detail.data.cash.available).toBe(FINAL_CASH);

  await runJob("apply-corporate-actions", DAY_D4);
  expect(await dividendJournalCount()).toBe(1);
  const again = await apiRequest<{ cash: { available: number } }>("GET", `/accounts/${baseAccountId}`);
  expect(again.data.cash.available).toBe(FINAL_CASH);
});

it("reconcile-ledger reports no mismatch for this account", async () => {
  const result = await runJob("reconcile-ledger", DAY_D4);
  const mismatches = (result.detail["mismatches"] as Array<{ accountId: string }>) ?? [];
  expect(mismatches.filter((m) => m.accountId === baseAccountId)).toEqual([]);
});
