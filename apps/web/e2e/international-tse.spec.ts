// Replays the Tokyo session of 2026-06-02 (00:00–06:30 UTC): the worker's FX loop reads the wall clock,
// so the replay stays in the past. Users `e2e-tse+*@example.test` and their orders stay in the dev DB.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { specClientHeaders, specClientIp } from "./support/client-ip";
import {
  assertNoForeignSubscribers,
  publishReplayClock,
  waitForSessionSubscribers,
  waitForStreamDrained,
} from "./support/replay-session";
import { createVerifiedUser, signInPage } from "./support/users";
import { valkeyCommands } from "./support/valkey";

const SPEC_CLIENT_ID = 18;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const API_ORIGIN = "http://127.0.0.1:3009";
const WEB_ORIGIN = "http://localhost:5178";
const VALKEY_DB = 13;
const SESSION_DATE = "2026-06-02";
const PREVIOUS_SESSION_DATE = "2026-06-01";
const SESSION_OPENS_AT = "2026-06-02T00:00:00.000Z";
const BREAK_STARTS_AT = "2026-06-02T02:30:00.000Z";
const BREAK_ENDS_AT = "2026-06-02T03:30:00.000Z";
const SESSION_CLOSES_AT = "2026-06-02T06:30:00.000Z";
const SYMBOL = "7203.T";
const FX_SOURCE = "e2e-tse";

const CLOCK_FX = "2026-06-02T00:50:00.000Z";
const CLOCK_ORDER = "2026-06-02T01:00:30.000Z";
const FX_RATES = [
  { ts: "2026-06-02T00:45:00.000Z", rate: "154.0000" },
  { ts: "2026-06-02T00:50:30.000Z", rate: "155.0000" },
] as const;

const PREVIOUS_CLOSE = 28_340; // 2 834,0 ¥ in tenths of a yen; band 3 330,0 / 2 334,0
const LIMIT_PRICE = 28_340;
const LOT = 100;
const JPY_AFTER_FX = 309_690; // 2 000,00 USD x 155 less the 10 bps spread, floored to the yen
const COST_YEN = 283_400; // 100 x 2 834 ¥
const FEE_YEN = 284; // ceil(10 bps of 283 400)
const JPY_AFTER_FILL = JPY_AFTER_FX - COST_YEN - FEE_YEN;

// The 15-minute bar that started (00:45) before the order (01:00:30) is not eligible; the 01:15 bar is.
const STALE_BAR_START = "2026-06-02T00:45:00.000Z";
const ELIGIBLE_BAR_START = "2026-06-02T01:15:00.000Z";
const CROSSING_BAR = { open: 28_400, high: 28_450, low: 28_300, close: 28_350, volume: 120_000 } as const;
const FRESH_AS_OF = "2026-06-02T00:45:00Z";

const FX_FILL_TIMEOUT_MS = 90_000;
const FX_REFRESH_INTERVAL_MS = 3000;
const FILL_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 240_000;

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

const insertedRows = { calendar: false, latestPrice: false, bar: false, group: false };

async function withDatabase<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function seedTseMarket(client: pg.Client): Promise<void> {
  const calendar = await client.query(
    `INSERT INTO trading_calendar (market, date, is_trading_day, source, opens_at, closes_at, break_starts_at, break_ends_at)
     VALUES ('tse', $1, true, 'e2e', $2, $3, $4, $5)
     ON CONFLICT (market, date) DO NOTHING`,
    [SESSION_DATE, SESSION_OPENS_AT, SESSION_CLOSES_AT, BREAK_STARTS_AT, BREAK_ENDS_AT],
  );
  insertedRows.calendar = (calendar.rowCount ?? 0) > 0;
  await client.query(
    `INSERT INTO instruments (symbol, exchange, name, kind, price_scale, status, market, currency)
     VALUES ($1, 'TSE', 'Toyota Motor Corp.', 'stock', 1, 'listed', 'tse', 'JPY')
     ON CONFLICT (symbol) DO NOTHING`,
    [SYMBOL],
  );
  const group = await client.query(
    `INSERT INTO instrument_groups (code, symbol) VALUES ('TSE_UNIVERSE', $1) ON CONFLICT DO NOTHING`,
    [SYMBOL],
  );
  insertedRows.group = (group.rowCount ?? 0) > 0;
  const bar = await client.query(
    `INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)
     VALUES ($1, $2, $3, $3, $3, $3, 1000, 'e2e') ON CONFLICT (symbol, date) DO NOTHING`,
    [SYMBOL, PREVIOUS_SESSION_DATE, PREVIOUS_CLOSE],
  );
  insertedRows.bar = (bar.rowCount ?? 0) > 0;
  const price = await client.query(
    `INSERT INTO latest_prices (symbol, close, ts) VALUES ($1, $2, $3) ON CONFLICT (symbol) DO NOTHING`,
    [SYMBOL, PREVIOUS_CLOSE, CLOCK_FX],
  );
  insertedRows.latestPrice = (price.rowCount ?? 0) > 0;
  for (const { ts, rate } of FX_RATES) {
    await client.query(
      `INSERT INTO fx_rates (pair, ts, rate, source) VALUES ('USDJPY', $1, $2, $3) ON CONFLICT (pair, ts) DO NOTHING`,
      [ts, rate, FX_SOURCE],
    );
  }
}

function quoteJson(price: number, tsMs: number): string {
  return JSON.stringify({
    v: 1, sym: SYMBOL, ts: tsMs, px: price, ref: 0, ceil: 0, floor: 0, open: price, high: price, low: price,
    chg: 0, chgPct: 0, vol: 1000, bid: [], ask: [], session: "CONT",
  });
}

async function seedValkeyMarketData(): Promise<void> {
  await valkeyCommands(
    [
      ["SET", "market:tse:status", "open"],
      // The API derives degraded from last_ok age (BR-176); the replay has no live Yahoo poll.
      ["SET", "market:tse:last_ok", CLOCK_ORDER],
      ["HSET", `fresh:${SYMBOL}`, "class", "delayed", "asOf", FRESH_AS_OF],
      ["HSET", `quote:${SYMBOL}`, "json", quoteJson(PREVIOUS_CLOSE, Date.parse(FRESH_AS_OF))],
    ],
    { db: VALKEY_DB },
  );
}

async function injectBar(start: string): Promise<void> {
  const { open, high, low, close, volume } = CROSSING_BAR;
  const tuple = JSON.stringify([Date.parse(start), open, high, low, close, volume]);
  await valkeyCommands([["XADD", "md:bars:15m", "*", "v", "1", "sym", SYMBOL, "b", tuple, "closed", "true"]], { db: VALKEY_DB });
}

test.beforeAll(async () => {
  await withDatabase(seedTseMarket);
  await seedValkeyMarketData();
  await waitForSessionSubscribers(VALKEY_DB);
  await assertNoForeignSubscribers(VALKEY_DB);
  await publishReplayClock(VALKEY_DB, Date.parse(CLOCK_FX));
});

test.afterAll(async () => {
  await withDatabase(async (client) => {
    await client.query(`DELETE FROM fx_rates WHERE source = $1`, [FX_SOURCE]);
    if (insertedRows.group) await client.query(`DELETE FROM instrument_groups WHERE code = 'TSE_UNIVERSE' AND symbol = $1`, [SYMBOL]);
    if (insertedRows.latestPrice) await client.query(`DELETE FROM latest_prices WHERE symbol = $1`, [SYMBOL]);
    if (insertedRows.bar) await client.query(`DELETE FROM ohlcv_1d WHERE symbol = $1 AND date = $2`, [SYMBOL, PREVIOUS_SESSION_DATE]);
    if (insertedRows.calendar) await client.query(`DELETE FROM trading_calendar WHERE market = 'tse' AND date = $1`, [SESSION_DATE]);
  });
  await valkeyCommands(
    [["DEL", `quote:${SYMBOL}`, `fresh:${SYMBOL}`, "market:tse:status", "market:tse:last_ok", "md:bars:15m"]],
    { db: VALKEY_DB },
  );
});

async function tseOrders(email: string): Promise<readonly Record<string, unknown>[]> {
  return withDatabase(async (client) => {
    const result = await client.query(
      `SELECT o.placed_at, o.status, f.bar_ts, f.price, f.qty
         FROM orders o
         JOIN paper_accounts a ON a.id = o.account_id JOIN users u ON u.id = a.user_id
         LEFT JOIN fills f ON f.order_id = o.id
        WHERE u.email = $1 AND o.symbol = $2 ORDER BY o.placed_at`,
      [email, SYMBOL],
    );
    return result.rows as Record<string, unknown>[];
  });
}

function walletCard(page: Page, currency: string) {
  return page.locator("div.rounded-md", { has: page.getByText(currency, { exact: true }) }).filter({ hasText: "Phong tỏa" });
}

function yen(amount: number): string {
  return new Intl.NumberFormat("vi-VN").format(amount);
}

async function openAccountAndBuyYen(page: Page): Promise<void> {
  await page.goto("/trade");
  await page.getByRole("button", { name: "Quốc tế" }).click();
  await page.getByRole("button", { name: "Mở tài khoản quốc tế" }).click();
  await expect(page.getByRole("heading", { name: "Ví ngoại tệ & Danh mục" })).toBeVisible();

  await page.getByRole("button", { name: "Đổi tiền", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Đổi tiền ngoại tệ" });
  await dialog.getByLabel("Từ ví").selectOption("USD");
  await dialog.getByLabel("Sang ví").selectOption("JPY");
  await dialog.getByLabel("Số tiền").fill("2.000,00");
  await dialog.getByRole("button", { name: "Xác nhận đổi tiền" }).click();
  await expect(dialog).toHaveCount(0);

  // FX fills publish no event: remount the international panel until the worker's 60 s loop fills it.
  await expect(async () => {
    await page.getByRole("button", { name: "Cơ sở" }).click();
    await page.getByRole("button", { name: "Quốc tế" }).click();
    await expect(walletCard(page, "JPY")).toContainText(yen(JPY_AFTER_FX), { timeout: FX_REFRESH_INTERVAL_MS });
  }).toPass({ timeout: FX_FILL_TIMEOUT_MS, intervals: [FX_REFRESH_INTERVAL_MS] });
}

async function buyOneLotAndFill(page: Page, email: string): Promise<void> {
  await publishReplayClock(VALKEY_DB, Date.parse(CLOCK_ORDER));
  await page.getByLabel("Mã CK").fill(SYMBOL);
  await page.getByRole("button", { name: "Tìm" }).click();
  await expect(page.getByRole("region", { name: `Diễn biến ${SYMBOL}` })).toBeVisible();
  await expect(page.getByText("Trần 3.330,0 · Sàn 2.334,0")).toBeVisible();
  await page.getByRole("button", { name: "Mua", exact: true }).click();
  await page.getByLabel("Khối lượng").fill(String(LOT));
  await page.getByLabel("Giá (¥)").fill("2.834");
  await page.getByRole("button", { name: "Đặt lệnh" }).click();
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();
  expect((await tseOrders(email))[0]?.["placed_at"]).toEqual(new Date(CLOCK_ORDER));

  await injectBar(STALE_BAR_START);
  await waitForStreamDrained(VALKEY_DB, { stream: "md:bars:15m", group: "matcher15" });
  expect(await tseOrders(email)).toMatchObject([{ status: "open", bar_ts: null }]);

  await injectBar(ELIGIBLE_BAR_START);
  await expect(page.getByRole("tab", { name: /Đã khớp \(1\)/ })).toBeVisible({ timeout: FILL_TIMEOUT_MS });
  const [order] = await tseOrders(email);
  expect(order).toMatchObject({ status: "filled", price: String(LIMIT_PRICE), qty: LOT });
  expect(order?.["bar_ts"]).toEqual(new Date(ELIGIBLE_BAR_START));
  await expect(walletCard(page, "JPY")).toContainText(yen(JPY_AFTER_FILL));
}

test("TSE demo: buy one lot of 7203.T from the JPY wallet on a delayed 15-minute bar", async ({ page }) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  const { email } = await createVerifiedUser({ prefix: "e2e-tse", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);

  await test.step("open the international account and exchange 2.000,00 USD to yen", () => openAccountAndBuyYen(page));
  await test.step("buy 100 at 2.834 ¥: pending on the bar that started before the order, filled on the next", () =>
    buyOneLotAndFill(page, email));
});
