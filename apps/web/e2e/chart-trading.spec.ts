// F-21 end to end: a filled FPT buy draws the cost line, a pending LO gets a drag handle, and a
// confirmed drag replaces the order. Users `e2e-chart+*@example.test` and their 2030 rows stay in
// the dev DB, like trading.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";

import { foreignSubscribers } from "./support/subscribers";
import { specClientHeaders, specClientIp } from "./support/client-ip";
import { createVerifiedUser, signInPage } from "./support/users";
import { valkeyCommands } from "./support/valkey";

const SPEC_CLIENT_ID = 11;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const API_ORIGIN = "http://127.0.0.1:3006";
const WEB_ORIGIN = "http://localhost:5176";
const VALKEY_DB = 13;
const REPLAY_DATE = "2030-01-07";
const CONT_SINCE_TS = Date.parse("2030-01-07T02:15:00.000Z"); // 09:15 ICT
// Replay clocks only move forward: calendar.spec.ts runs before at 09:20 and conditional.spec.ts after at 09:30.
const CLOCK_TS = Date.parse("2030-01-07T02:25:00.000Z"); // 09:25 ICT
const BUY_BAR_TS = Date.parse("2030-01-07T02:26:00.000Z");
const TIMEOUT_MS = 10_000;
const PUBSUB_POLL_MS = 100;
const MIN_SESSION_SUBSCRIBERS = 2;
const VOLUME = 50_000;
const MAX_DRAG_PIXELS = 40;
const PENDING_LINE = "Mua LO · 100";
const QUANTITY = 100;
const BUY_BAR = { open: 44_800, high: 44_900, low: 44_400, close: 44_500 } as const;
const PENDING_PRICE = 44_000;
const HTTP_CREATED = 201;
const HALF = 2;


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

async function placeBuy(page: Page, price: string): Promise<void> {
  await page.getByRole("button", { name: "Mua" }).click();
  await page.getByRole("button", { name: "LO" }).click();
  await page.getByLabel("Khối lượng").fill("100");
  await page.getByLabel("Giá").fill(price);
  await page.getByRole("button", { name: "Đặt lệnh" }).click();
}

/**
 * The dev DB only holds 2024 FPT candles near 100.000 đ while the replay trades near 44.000 đ, so the
 * order line sits off the visible price range. Drags grow one pixel at a time until the snapped price
 * moves by at least one tick, which opens the confirmation.
 */
async function dragHandleUntilRepriced(page: Page): Promise<void> {
  const handle = page.getByRole("button", { name: `Kéo ${PENDING_LINE}` });
  await handle.scrollIntoViewIfNeeded();
  const dialog = page.getByRole("dialog", { name: "Xác nhận đổi giá" });
  for (let pixels = 1; pixels <= MAX_DRAG_PIXELS; pixels += 1) {
    const box = await handle.boundingBox();
    if (box === null) throw new Error("The drag handle has no bounding box.");
    const x = box.x + box.width / HALF;
    const y = box.y + box.height / HALF;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - pixels);
    await page.mouse.up();
    if (await dialog.isVisible()) return;
  }
  throw new Error(`Dragging up to ${String(MAX_DRAG_PIXELS)} px never changed the price by one tick.`);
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
  // md:bars:1m stays: the worker's consumer group lives on it and later trading specs share the stack.
  await valkeyCommands([["HDEL", "sys:state", "phase:HOSE"]], { db: VALKEY_DB });
});

test("the chart shows the position and a confirmed drag replaces the pending LO (F-21, BR-115, BR-116)", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-chart", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  await page.goto("/trade?symbol=FPT");
  await placeBuy(page, "44.500");
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();
  const bar = JSON.stringify([BUY_BAR_TS, BUY_BAR.open, BUY_BAR.high, BUY_BAR.low, BUY_BAR.close, VOLUME]);
  await valkeyCommands([["XADD", "md:bars:1m", "*", "sym", "FPT", "closed", "true", "b", bar]], { db: VALKEY_DB });
  await expect(page.getByRole("tab", { name: /Đã khớp \(1\)/ })).toBeVisible({ timeout: TIMEOUT_MS });
  await placeBuy(page, "44.000");
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();

  const overlayResponse = page.waitForResponse((response) => response.url().includes("/chart-overlay?symbol=FPT") && response.ok());
  await page.goto("/symbol/FPT?tf=1D");
  const overlay = (await (await overlayResponse).json()) as { position: { quantity: number } | null; pendingOrders: { limitPrice: number }[] };
  expect(overlay.position?.quantity).toBe(QUANTITY);
  expect(overlay.pendingOrders.map((order) => order.limitPrice)).toEqual([PENDING_PRICE]);

  await dragHandleUntilRepriced(page);
  const dialog = page.getByRole("dialog", { name: "Xác nhận đổi giá" });
  await expect(dialog).toContainText("Đổi giá 44.000 thành");
  const replaced = page.waitForResponse((response) => response.url().includes("/replace") && response.status() === HTTP_CREATED);
  await dialog.getByRole("button", { name: "Xác nhận" }).click();
  await replaced;

  await page.goto("/trade?symbol=FPT");
  await expect(page.getByRole("tab", { name: /Đã hủy \(1\)/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();
});
