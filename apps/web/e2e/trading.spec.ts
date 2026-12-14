// Users `e2e-trade+*@example.test`, their 2030 orders, and the published 2030 `sys:session` clock stay in dev DB/process state (same pattern as realtime.spec.ts).
import { expect, test } from "@playwright/test";
import pg from "pg";
import { specClientHeaders, specClientIp } from "./support/client-ip";
import { createVerifiedUser, signInPage } from "./support/users";
import { foreignSubscribers } from "./support/subscribers";
import { valkeyCommands } from "./support/valkey";

const SPEC_CLIENT_ID = 13;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const API_ORIGIN = "http://127.0.0.1:3006";
const WEB_ORIGIN = "http://localhost:5176";
const VALKEY_DB = 13;
const REPLAY_DATE = "2030-01-07";
const CLOCK_TS = "2030-01-07T03:05:00.000Z";
const BAR_TS_MS = Date.parse("2030-01-07T03:07:00.000Z"); // 10:07 ICT
const FILL_TIMEOUT_MS = 10_000;
const PUBSUB_POLL_MS = 100;
const MIN_SESSION_SUBSCRIBERS = 2;
const BAR_OPEN = 44_800;
const BAR_HIGH = 44_900;
const BAR_LOW = 44_400;
const BAR_CLOSE = 44_500;
const BAR_VOL = 50_000;
// 100 × 44.000 + 0,15% fee (6.600), held by the LO buy until it fills or is cancelled.
const HOLD_100_AT_44000 = "4.406.600 đ";
const HTTP_UNPROCESSABLE = 422;


test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });
let insertedReferencePrice = false;

async function waitForSessionSubscribers(): Promise<void> {
  const deadline = Date.now() + FILL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const raw = await valkeyCommands([["PUBSUB", "NUMSUB", "sys:session"]], { db: VALKEY_DB });
    const match = /\r\n:(\d+)\r\n/.exec(raw);
    if (match && Number(match[1]) >= MIN_SESSION_SUBSCRIBERS) return;
    await new Promise((resolve) => setTimeout(resolve, PUBSUB_POLL_MS));
  }
  throw new Error("Timed out waiting for >= 2 subscribers on sys:session");
}

// The suite publishes a 2030 replay clock and order events; any subscriber outside db 13
// (a dev api/worker/processor, another worktree's stack) would receive them too.
async function assertNoForeignSubscribers(): Promise<void> {
  const clients = await valkeyCommands([["CLIENT", "LIST"]], { db: VALKEY_DB });
  const foreign = foreignSubscribers(clients, VALKEY_DB);
  if (foreign.length > 0) {
    throw new Error(
      `Valkey pub/sub has subscribers outside db ${String(VALKEY_DB)}: ${foreign.join("; ")}. ` +
        "Stop the dev api/worker/processor (pub/sub is shared by every db) and rerun.",
    );
  }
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

  const phaseJson = JSON.stringify({ phase: "CONT", ts: Date.parse(CLOCK_TS) });
  const quoteJson = JSON.stringify({
    v: 1,
    sym: "FPT",
    ts: Date.parse(CLOCK_TS),
    px: 44_900,
    ref: 44_900,
    ceil: 48_000,
    floor: 41_800,
    open: 44_900,
    high: 45_000,
    low: 44_500,
    chg: 0,
    chgPct: 0,
    vol: 100_000,
    bid: [],
    ask: [],
    session: "CONT",
  });
  await valkeyCommands(
    [
      ["HSET", "sys:state", "phase:HOSE", phaseJson],
      ["HSET", "quote:FPT", "json", quoteJson],
    ],
    { db: VALKEY_DB },
  );
  await waitForSessionSubscribers();
  await assertNoForeignSubscribers();
  await valkeyCommands(
    [["PUBLISH", "sys:session", JSON.stringify({ v: 1, kind: "clock", ts: Date.parse(CLOCK_TS) })]],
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
  await valkeyCommands(
    [
      ["DEL", "quote:FPT"],
      ["HDEL", "sys:state", "phase:HOSE"],
      ["DEL", "md:bars:1m"],
    ],
    { db: VALKEY_DB },
  );
});

test("buy fills live in the order book; selling at once shows the T+2 message", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-trade", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  await page.goto("/trade?symbol=FPT");

  await page.getByRole("button", { name: "Mua" }).click();
  await page.getByRole("button", { name: "LO" }).click();
  await page.getByLabel("Khối lượng").fill("100");
  await page.getByLabel("Giá").fill("44.500");
  await page.getByRole("button", { name: "Đặt lệnh" }).click();

  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();

  const barTuple = JSON.stringify([BAR_TS_MS, BAR_OPEN, BAR_HIGH, BAR_LOW, BAR_CLOSE, BAR_VOL]);
  await valkeyCommands(
    [["XADD", "md:bars:1m", "*", "sym", "FPT", "closed", "true", "b", barTuple]],
    { db: VALKEY_DB },
  );

  await expect(page.getByRole("tab", { name: /Đã khớp \(1\)/ })).toBeVisible({ timeout: FILL_TIMEOUT_MS });
  await page.getByRole("tab", { name: /Đã khớp \(1\)/ }).click();
  await expect(page.getByRole("tabpanel", { name: /Đã khớp/ }).getByText("FPT")).toBeVisible();
  await expect(page.getByText("100 về 09/01")).toBeVisible();

  // Live P&L (Ruling 16): quote:FPT px 44.900 is above the fee-inclusive average cost.
  const positionRow = page.locator("section", { has: page.getByRole("heading", { name: "Danh mục" }) })
    .locator("tbody tr", { hasText: "FPT" });
  const pnlCell = positionRow.locator("td").last();
  await expect(pnlCell).toHaveText(/^\+[\d.]+ \(\+\d+,\d{2}%\)$/);
  await expect(pnlCell).toHaveClass(/text-up/);

  await page.getByRole("button", { name: "Bán" }).click();
  await page.getByRole("button", { name: "LO" }).click();
  await page.getByLabel("Khối lượng").fill("100");
  await page.getByLabel("Giá").fill("45.000");
  await page.getByRole("button", { name: "Đặt lệnh" }).click();
  await expect(page.getByText(/cổ phiếu mua chờ về \(T\+2\)/)).toBeVisible();

  // AT-S6-03: the ticket stops the sell before it leaves the browser, so send the same sell
  // straight to the API to prove the server refuses unsettled shares too (BR-46).
  const headers = { origin: WEB_ORIGIN, "content-type": "application/json" };
  const accounts = (await (await page.request.get(`${WEB_ORIGIN}/api/v1/accounts`, { headers })).json()) as {
    accounts: { id: string; kind: string }[];
  };
  const baseId = accounts.accounts.find((account) => account.kind === "base")!.id;
  const sell = await page.request.post(`${WEB_ORIGIN}/api/v1/accounts/${baseId}/orders`, {
    headers,
    data: { clientOrderId: `e2e-t2-sell-${String(Date.now())}`, symbol: "FPT", side: "sell", type: "LO", quantity: 100, limitPrice: 45_000 },
  });
  expect(sell.status()).toBe(HTTP_UNPROCESSABLE);
  expect(await sell.json()).toMatchObject({ code: "ORDER_POSITION_INSUFFICIENT" });
});

test("cancel releases the hold", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-trade", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  await page.goto("/trade?symbol=FPT");

  await page.getByRole("button", { name: "Mua" }).click();
  await page.getByRole("button", { name: "LO" }).click();
  await page.getByLabel("Khối lượng").fill("100");
  await page.getByLabel("Giá").fill("44.000");
  await page.getByRole("button", { name: "Đặt lệnh" }).click();

  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();
  await expect(page.getByText(`Tiền phong tỏa: ${HOLD_100_AT_44000}`)).toBeVisible();
  await page.getByRole("button", { name: "Hủy" }).click();

  await expect(page.getByRole("tab", { name: /Đã hủy \(1\)/ })).toBeVisible();
  await expect(page.getByText("Tiền phong tỏa: 0 đ")).toBeVisible();
});

test("reset starts period 2 with 1.000.000.000 đ and keeps period 1 readable", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-trade", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  await page.goto("/trade?symbol=FPT");

  await page.getByRole("button", { name: "Mua" }).click();
  await page.getByRole("button", { name: "LO" }).click();
  await page.getByLabel("Khối lượng").fill("100");
  await page.getByLabel("Giá").fill("44.000");
  await page.getByRole("button", { name: "Đặt lệnh" }).click();
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();

  await page.getByRole("button", { name: "Đặt lại tài khoản" }).click();
  await page.getByRole("button", { name: "Đặt lại", exact: true }).click();
  await expect(page.getByText("Đã đặt lại tài khoản. Bắt đầu giai đoạn 2.")).toBeVisible();

  await expect(page.getByLabel("Giai đoạn")).toContainText("Giai đoạn 2");
  await expect(page.getByText("Tiền khả dụng: 1.000.000.000 đ")).toBeVisible();

  const periodSelect = page.getByLabel("Giai đoạn");
  const period1Option = await periodSelect.locator("option", { hasText: "Giai đoạn 1" }).getAttribute("value");
  expect(period1Option).toBeTruthy();
  await periodSelect.selectOption(period1Option!);

  await expect(page.getByText("Giai đoạn đã đóng — chỉ xem.")).toBeVisible();
  await page.getByRole("tab", { name: /Đã hủy \(1\)/ }).click();
  await expect(page.locator("table").getByText("FPT")).toBeVisible();
});

test("order entry is blocked while the browser is offline (BR-145, RF11)", async ({ page, context }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-trade", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  await page.goto("/trade?symbol=FPT");
  const submit = page.getByRole("button", { name: "Đặt lệnh", exact: true });
  await expect(submit).toBeEnabled();

  await context.setOffline(true);
  await expect(submit).toBeDisabled();
  await expect(page.getByText("Mất kết nối — không thể đặt lệnh")).toBeVisible();

  await context.setOffline(false);
  await expect(submit).toBeEnabled();
});

// F-23 / BR-126: the trading stack has no processor, so the tape the processor would LPUSH for
// today's VN date is written directly; the "Khớp lệnh" tab must show it within 10 s.
test("the symbol page's Khớp lệnh tab shows the time and sales tape", async ({ page }) => {
  const VN_OFFSET_MS = 25_200_000;
  const ISO_DATE_LENGTH = 10;
  const today = new Date(Date.now() + VN_OFFSET_MS).toISOString().slice(0, ISO_DATE_LENGTH);
  const key = `trades:FPT:${today}`;
  const tradeTs = Date.now();
  await valkeyCommands([["DEL", key], ["LPUSH", key, JSON.stringify([tradeTs, BAR_CLOSE, BAR_VOL, "B"])]], { db: VALKEY_DB });
  try {
    await page.goto("/symbol/FPT");
    await page.getByRole("tab", { name: "Khớp lệnh" }).click();
    const rows = page.getByRole("tabpanel").getByRole("row");
    const HEADER_AND_ONE_TRADE = 2;
    await expect.poll(() => rows.count(), { timeout: FILL_TIMEOUT_MS }).toBeGreaterThanOrEqual(HEADER_AND_ONE_TRADE);
    await expect(page.getByRole("tabpanel").getByRole("cell", { name: "50.000" })).toBeVisible();
  } finally {
    await valkeyCommands([["DEL", key]], { db: VALKEY_DB });
  }
});
