// F-26 end to end: a held FPT position, a stop-loss placed from the position row (vi-VN input),
// a crossing 1m bar through the worker, then the row reads "Đã kích hoạt" and the bell has the
// notification. Users `e2e-cond+*@example.test` and their 2030 rows stay in the dev DB, like trading.spec.ts.
import { expect, test } from "@playwright/test";
import pg from "pg";
import { foreignSubscribers } from "./support/subscribers";
import { specClientHeaders, specClientIp } from "./support/client-ip";
import { createVerifiedUser, signInPage } from "./support/users";
import { valkeyCommands } from "./support/valkey";

const SPEC_CLIENT_ID = 12;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const API_ORIGIN = "http://127.0.0.1:3006";
const WEB_ORIGIN = "http://localhost:5176";
const WORKER_JOBS_ORIGIN = "http://127.0.0.1:8096";
const INTERNAL_JOBS_TOKEN = "e2e-trading-internal-jobs-token-40-chars-ok";
const VALKEY_DB = 13;
const REPLAY_DATE = "2030-01-07";
const SETTLE_DATE = "2030-01-09";
const CONT_SINCE_TS = Date.parse("2030-01-07T02:15:00.000Z"); // 09:15 ICT
// Replay clocks only move forward and trading.spec.ts (run next) starts at 10:05, so stay before it.
const CLOCK_TS = Date.parse("2030-01-07T02:30:00.000Z"); // 09:30 ICT
const BUY_BAR_TS = Date.parse("2030-01-07T02:31:00.000Z");
const CROSS_BAR_TS = Date.parse("2030-01-07T02:35:00.000Z");
const AFTER_BAR_TS = Date.parse("2030-01-07T02:36:00.000Z");
const TIMEOUT_MS = 10_000;
const PUBSUB_POLL_MS = 100;
const MIN_SESSION_SUBSCRIBERS = 2;
const VOLUME = 50_000;


test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });
let insertedReferencePrice = false;

async function waitForSessionSubscribers(): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const raw = await valkeyCommands([["PUBSUB", "NUMSUB", "sys:session"]], { db: VALKEY_DB });
    const match = /\r\n:(\d+)\r\n/.exec(raw);
    if (match && Number(match[1]) >= MIN_SESSION_SUBSCRIBERS) return;
    await new Promise((resolve) => setTimeout(resolve, PUBSUB_POLL_MS));
  }
  throw new Error("Timed out waiting for >= 2 subscribers on sys:session");
}

async function publishBar(ts: number, prices: { open: number; high: number; low: number; close: number }): Promise<void> {
  const bar = JSON.stringify([ts, prices.open, prices.high, prices.low, prices.close, VOLUME]);
  await valkeyCommands([["XADD", "md:bars:1m", "*", "sym", "FPT", "closed", "true", "b", bar]], { db: VALKEY_DB });
}

async function settleT2(): Promise<void> {
  // The worker jobs server listens on loopback only (127.0.0.1) and has no TLS; this is a local test.
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request
  const res = await fetch(`${WORKER_JOBS_ORIGIN}/internal/jobs/settle-t2`, {
    method: "POST",
    headers: { authorization: `Bearer ${INTERNAL_JOBS_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ tradingDate: SETTLE_DATE }),
  });
  if (!res.ok) throw new Error(`settle-t2 failed with HTTP ${String(res.status)}: ${await res.text()}`);
}

test.beforeAll(async () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const result = await client.query(
      `INSERT INTO reference_prices (symbol, trading_date, ref, ceil, floor, source)
       VALUES ('FPT', $1, 44900, 48000, 41800, 'e2e')
       ON CONFLICT (symbol, trading_date) DO NOTHING`,
      [REPLAY_DATE],
    );
    insertedReferencePrice = (result.rowCount ?? 0) > 0;
  } finally {
    await client.end();
  }
  await valkeyCommands([["HSET", "sys:state", "phase:HOSE", JSON.stringify({ phase: "CONT", ts: CONT_SINCE_TS })]], { db: VALKEY_DB });
  await waitForSessionSubscribers();
  const foreign = foreignSubscribers(await valkeyCommands([["CLIENT", "LIST"]], { db: VALKEY_DB }), VALKEY_DB);
  if (foreign.length > 0) throw new Error(`Valkey pub/sub has subscribers outside db ${String(VALKEY_DB)}: ${foreign.join("; ")}.`);
  // The matcher started before sys:state was written, so it learns CONT from the live session event.
  await valkeyCommands(
    [
      ["PUBLISH", "sys:session", JSON.stringify({ v: 1, kind: "session", market: "HOSE", phase: "CONT", ts: CONT_SINCE_TS })],
      ["PUBLISH", "sys:session", JSON.stringify({ v: 1, kind: "clock", ts: CLOCK_TS })],
    ],
    { db: VALKEY_DB },
  );
});

test.afterAll(async () => {
  if (insertedReferencePrice) {
    const client = new pg.Client({ connectionString: DATABASE_URL });
    await client.connect();
    try {
      await client.query(`DELETE FROM reference_prices WHERE symbol = 'FPT' AND trading_date = $1`, [REPLAY_DATE]);
    } finally {
      await client.end();
    }
  }
  // md:bars:1m stays: the worker's consumer group lives on it and trading.spec.ts runs next in the same stack.
  await valkeyCommands([["HDEL", "sys:state", "phase:HOSE"]], { db: VALKEY_DB });
});

test("a stop-loss placed from the position triggers once on a crossing bar and notifies", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-cond", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  await page.goto("/trade?symbol=FPT");

  await page.getByRole("button", { name: "Mua" }).click();
  await page.getByRole("button", { name: "LO" }).click();
  await page.getByLabel("Khối lượng").fill("100");
  await page.getByLabel("Giá").fill("44.500");
  await page.getByRole("button", { name: "Đặt lệnh" }).click();
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();
  await publishBar(BUY_BAR_TS, { open: 44_800, high: 44_900, low: 44_400, close: 44_500 });
  await expect(page.getByRole("tab", { name: /Đã khớp \(1\)/ })).toBeVisible({ timeout: TIMEOUT_MS });

  await settleT2();
  await page.reload();
  await page.getByRole("button", { name: "Đặt cắt lỗ / chốt lời FPT" }).click();
  await page.getByLabel("Cắt lỗ", { exact: true }).check();
  await page.getByLabel("Giá kích hoạt cắt lỗ").fill("44.000");
  await page.getByRole("button", { name: "Đặt lệnh điều kiện" }).click();

  await page.getByRole("tab", { name: "Lệnh điều kiện" }).click();
  const panel = page.getByRole("tabpanel", { name: "Lệnh điều kiện" });
  await expect(panel.getByText("Đang chờ")).toBeVisible();
  await expect(panel.getByText("44.000")).toBeVisible();

  await publishBar(CROSS_BAR_TS, { open: 44_300, high: 44_300, low: 43_900, close: 44_000 });
  await publishBar(AFTER_BAR_TS, { open: 44_000, high: 44_100, low: 43_950, close: 44_050 });
  await expect(panel.getByText("Đã kích hoạt")).toBeVisible({ timeout: TIMEOUT_MS });

  await page.getByRole("button", { name: "Thông báo" }).click();
  await expect(page.getByText("Lệnh điều kiện đã kích hoạt: FPT bán 100 @ 44.000")).toBeVisible({ timeout: TIMEOUT_MS });
});
