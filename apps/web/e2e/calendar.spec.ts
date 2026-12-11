// F-24 end to end: seeded ex-dates show in the month view; "Danh mục" keeps only the symbol the
// user holds. Runs in playwright.trading.config.ts (needs the matcher to fill the buy). Users
// `e2e-cal+*@example.test`, their 2030 orders and the E2ECAL instrument stay in the dev DB.
import { expect, test } from "@playwright/test";
import pg from "pg";
import { foreignSubscribers } from "./support/subscribers";
import { specClientHeaders, specClientIp } from "./support/client-ip";
import { createVerifiedUser, signInPage } from "./support/users";
import { valkeyCommands } from "./support/valkey";

const SPEC_CLIENT_ID = 10;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const API_ORIGIN = "http://127.0.0.1:3006";
const WEB_ORIGIN = "http://localhost:5176";
const VALKEY_DB = 13;
const REPLAY_DATE = "2030-01-07";
const OTHER_SYMBOL = "E2ECAL";
const HELD_EX_DATE = "2030-01-21";
const OTHER_EX_DATE = "2030-01-22";
// Replay clocks only move forward; conditional.spec.ts (09:30) and trading.spec.ts (10:05) run after this.
const CONT_SINCE_TS = Date.parse("2030-01-07T02:15:00.000Z"); // 09:15 ICT
const CLOCK_TS = Date.parse("2030-01-07T02:20:00.000Z"); // 09:20 ICT
const BUY_BAR_TS = Date.parse("2030-01-07T02:21:00.000Z");
const TIMEOUT_MS = 10_000;
const PUBSUB_POLL_MS = 100;
const MIN_SESSION_SUBSCRIBERS = 2;
const VOLUME = 50_000;
const BUY_BAR = { open: 44_800, high: 44_900, low: 44_400, close: 44_500 };


test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });
let insertedReferencePrice = false;
let insertedActionIds: string[] = [];

async function withDatabase<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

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

test.beforeAll(async () => {
  await withDatabase(async (client) => {
    const reference = await client.query(
      `INSERT INTO reference_prices (symbol, trading_date, ref, ceil, floor, source)
       VALUES ('FPT', $1, 44900, 48000, 41800, 'e2e')
       ON CONFLICT (symbol, trading_date) DO NOTHING`,
      [REPLAY_DATE],
    );
    insertedReferencePrice = (reference.rowCount ?? 0) > 0;
    await client.query(
      `INSERT INTO instruments (symbol, exchange, kind, price_scale, status)
       VALUES ($1, 'HOSE', 'stock', 0, 'listed') ON CONFLICT (symbol) DO NOTHING`,
      [OTHER_SYMBOL],
    );
    const actions = await client.query<{ id: string }>(
      `INSERT INTO corporate_actions (symbol, kind, ex_date, cash_per_share, source, status)
       VALUES ('FPT', 'cash_dividend', $1, 1000, 'dnse', 'confirmed'),
              ($2, 'cash_dividend', $3, 500, 'dnse', 'confirmed')
       ON CONFLICT (symbol, kind_class, ex_date) DO NOTHING
       RETURNING id`,
      [HELD_EX_DATE, OTHER_SYMBOL, OTHER_EX_DATE],
    );
    insertedActionIds = actions.rows.map((row) => row.id);
  });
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
  await withDatabase(async (client) => {
    await client.query(`DELETE FROM corporate_actions WHERE id = ANY($1::bigint[])`, [insertedActionIds]);
    if (insertedReferencePrice) {
      await client.query(`DELETE FROM reference_prices WHERE symbol = 'FPT' AND trading_date = $1`, [REPLAY_DATE]);
    }
  });
  await valkeyCommands([["HDEL", "sys:state", "phase:HOSE"]], { db: VALKEY_DB });
});

test("month view lists seeded ex-dates; holdings scope keeps only the held symbol", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-cal", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);

  await page.goto("/trade?symbol=FPT");
  await page.getByRole("button", { name: "Mua" }).click();
  await page.getByRole("button", { name: "LO" }).click();
  await page.getByLabel("Khối lượng").fill("100");
  await page.getByLabel("Giá").fill("44.500");
  await page.getByRole("button", { name: "Đặt lệnh" }).click();
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();
  const bar = JSON.stringify([BUY_BAR_TS, BUY_BAR.open, BUY_BAR.high, BUY_BAR.low, BUY_BAR.close, VOLUME]);
  await valkeyCommands([["XADD", "md:bars:1m", "*", "sym", "FPT", "closed", "true", "b", bar]], { db: VALKEY_DB });
  await expect(page.getByRole("tab", { name: /Đã khớp \(1\)/ })).toBeVisible({ timeout: TIMEOUT_MS });

  await page.getByRole("navigation", { name: "Trang chính" }).getByRole("link", { name: "Lịch sự kiện" }).click();
  await expect(page).toHaveURL(/\/calendar/);
  await page.goto("/calendar?month=2030-01");
  await expect(page.getByRole("heading", { name: "Tháng 1/2030" })).toBeVisible();
  const heldChip = page.getByRole("link", { name: "FPT · GDKHQ" });
  const otherChip = page.getByRole("link", { name: `${OTHER_SYMBOL} · GDKHQ` });
  await expect(heldChip).toBeVisible();
  await expect(otherChip).toBeVisible();
  await expect(page.getByRole("gridcell", { name: "21/01/2030" }).getByRole("link", { name: "FPT · GDKHQ" })).toBeVisible();

  await page.getByRole("tab", { name: "Danh mục" }).click();
  await expect(otherChip).toHaveCount(0);
  await expect(heldChip).toBeVisible();
});
