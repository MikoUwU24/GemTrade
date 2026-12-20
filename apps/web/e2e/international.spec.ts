// Replays a past US session (2026-06-02): the worker's FX loop reads the wall clock, so a replay clock in
// the future would never reach the rates. Users `e2e-intl+*@example.test` and their orders stay in the dev DB.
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

const SPEC_CLIENT_ID = 17;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const API_ORIGIN = "http://127.0.0.1:3008";
const WEB_ORIGIN = "http://localhost:5177";
const VALKEY_DB = 13;
const MINUTE_BARS_STREAM = "md:bars:1m";
const SESSION_DATE = "2026-06-02";
const SESSION_OPENS_AT = "2026-06-02T13:30:00.000Z";
const SESSION_CLOSES_AT = "2026-06-02T20:00:00.000Z";
const FX_SOURCE = "e2e-intl";
const REALTIME_SYMBOL = "AAPL.US";
const DELAYED_SYMBOL = "MSFT.US";
const REFERENCE_PRICE_CENTS = 33_900;
const DELAYED_REFERENCE_PRICE_CENTS = 48_500;

// Replay clock readings; each order takes its placed_at from the clock at that moment.
const CLOCK_FX_EXCHANGE = "2026-06-02T14:00:00.000Z";
const CLOCK_FX_BACK = "2026-06-02T14:10:00.000Z";
const CLOCK_LIMIT_ORDER = "2026-06-02T14:20:30.000Z";
const CLOCK_MARKET_ORDER = "2026-06-02T14:30:30.000Z";
const FX_RATES = [
  { ts: "2026-06-02T13:55:00.000Z", rate: "1.0800" },
  { ts: "2026-06-02T14:00:30.000Z", rate: "1.0850" },
  { ts: "2026-06-02T14:10:30.000Z", rate: "1.0900" },
] as const;

const FX_FILL_TIMEOUT_MS = 90_000;
const FX_REFRESH_INTERVAL_MS = 3000;
const FILL_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 300_000;

// 1m bar that started (14:20:00) before the limit order (14:20:30): its low is under the limit but it is not eligible.
const STALE_BAR_START = "2026-06-02T14:20:00.000Z";
const ELIGIBLE_BAR_START = "2026-06-02T14:21:00.000Z";
const LIMIT_PRICE_CENTS = 33_865;
const LIMIT_QUANTITY = 10;
const STALE_BAR = { open: 33_900, high: 33_950, low: 33_800, close: 33_850, volume: 2000 } as const;
const ELIGIBLE_BAR = { open: 33_900, high: 33_920, low: 33_850, close: 33_880, volume: 2000 } as const;
const DELAYED_STALE_BAR_START = "2026-06-02T14:15:00.000Z";
const DELAYED_BAR_START = "2026-06-02T14:45:00.000Z";
const DELAYED_BAR = { open: 48_500, high: 48_650, low: 48_400, close: 48_600, volume: 50_000 } as const;
const DELAYED_FRESH_AS_OF = "2026-06-02T14:30:00Z";
const MARKET_QUANTITY = 5;
const MARKET_FILL_PRICE_CENTS = 48_549;

// BR-199: season status reads the wall clock while orders read the replay clock, so the season is joined while
// it lies in the future and then opened on the replayed session after the demo (the clock only moves forward).
const US_SEASON_ID = "e2e00000-0000-4000-8000-000000000199";
const US_SEASON_NAME = "Giải Mỹ E2E";
const SEASON_SESSION_DATE = "2026-06-03";
const SEASON_UPCOMING_STARTS_ON = "2035-01-01";
const SEASON_ENDS_ON = "2035-01-31";
const SEASON_SESSION_OPENS_AT = "2026-06-03T13:30:00.000Z";
const SEASON_SESSION_CLOSES_AT = "2026-06-03T20:00:00.000Z";
const CLOCK_SEASON_ORDER = "2026-06-03T14:20:30.000Z";
const SEASON_BAR_START = "2026-06-03T14:21:00.000Z";
const SEASON_CASH_CENTS = 10_000_000;

type Bar = { readonly open: number; readonly high: number; readonly low: number; readonly close: number; readonly volume: number };

test.use({ extraHTTPHeaders: specClientHeaders(SPEC_CLIENT_ID) });

const insertedRows = { calendars: [] as string[], latestPrices: [] as string[], groups: [] as string[] };

function quoteJson(symbol: string, price: number, tsMs: number): string {
  return JSON.stringify({
    v: 1, sym: symbol, ts: tsMs, px: price, ref: 0, ceil: 0, floor: 0, open: price, high: price, low: price,
    chg: 0, chgPct: 0, vol: 1000, bid: [], ask: [], session: "CONT",
  });
}

async function withDatabase<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function seedUsMarket(client: pg.Client): Promise<void> {
  for (const session of [
    [SESSION_DATE, SESSION_OPENS_AT, SESSION_CLOSES_AT],
    [SEASON_SESSION_DATE, SEASON_SESSION_OPENS_AT, SEASON_SESSION_CLOSES_AT],
  ] as const) {
    const calendar = await client.query(
      `INSERT INTO trading_calendar (market, date, is_trading_day, source, opens_at, closes_at)
       VALUES ('us', $1, true, 'e2e', $2, $3)
       ON CONFLICT (market, date) DO NOTHING`,
      [...session],
    );
    if ((calendar.rowCount ?? 0) > 0) insertedRows.calendars.push(session[0]);
  }
  for (const [symbol, name] of [[REALTIME_SYMBOL, "Apple Inc."], [DELAYED_SYMBOL, "Microsoft Corp."]] as const) {
    await client.query(
      `INSERT INTO instruments (symbol, exchange, name, kind, price_scale, status, market, currency)
       VALUES ($1, 'NASDAQ', $2, 'stock', 2, 'listed', 'us', 'USD')
       ON CONFLICT (symbol) DO NOTHING`,
      [symbol, name],
    );
  }
  for (const [code, symbol] of [["US_UNIVERSE", REALTIME_SYMBOL], ["US_UNIVERSE", DELAYED_SYMBOL], ["US_REALTIME", REALTIME_SYMBOL]] as const) {
    const group = await client.query(
      `INSERT INTO instrument_groups (code, symbol) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [code, symbol],
    );
    if ((group.rowCount ?? 0) > 0) insertedRows.groups.push(`${code}|${symbol}`);
  }
  for (const [symbol, close] of [[REALTIME_SYMBOL, REFERENCE_PRICE_CENTS], [DELAYED_SYMBOL, DELAYED_REFERENCE_PRICE_CENTS]] as const) {
    const price = await client.query(
      `INSERT INTO latest_prices (symbol, close, ts) VALUES ($1, $2, $3) ON CONFLICT (symbol) DO NOTHING`,
      [symbol, close, CLOCK_FX_EXCHANGE],
    );
    if ((price.rowCount ?? 0) > 0) insertedRows.latestPrices.push(symbol);
  }
}

async function seedUsSeason(client: pg.Client): Promise<void> {
  await client.query(
    `INSERT INTO seasons (id, name, market, starts_on, ends_on, account_kind, initial_cash, rules)
     VALUES ($1, $2, 'us', $3, $4, 'international', $5, '{}'::jsonb)
     ON CONFLICT (id) DO UPDATE SET starts_on = EXCLUDED.starts_on`,
    [US_SEASON_ID, US_SEASON_NAME, SEASON_UPCOMING_STARTS_ON, SEASON_ENDS_ON, SEASON_CASH_CENTS],
  );
}

async function startSeasonOn(client: pg.Client, date: string): Promise<void> {
  await client.query(`UPDATE seasons SET starts_on = $2 WHERE id = $1`, [US_SEASON_ID, date]);
}

async function seedValkeyMarketData(): Promise<void> {
  const clockMs = Date.parse(CLOCK_FX_EXCHANGE);
  await valkeyCommands(
    [
      ["SET", "market:us:status", "open"],
      // The API derives degraded from last_ok age (BR-176, I3); the replay has no live ingest-us.
      ["SET", "market:us:last_ok", CLOCK_MARKET_ORDER],
      ["HSET", `fresh:${REALTIME_SYMBOL}`, "class", "realtime", "asOf", CLOCK_FX_EXCHANGE.replace(".000Z", "Z")],
      ["HSET", `fresh:${DELAYED_SYMBOL}`, "class", "delayed", "asOf", DELAYED_FRESH_AS_OF],
      ["HSET", `quote:${REALTIME_SYMBOL}`, "json", quoteJson(REALTIME_SYMBOL, REFERENCE_PRICE_CENTS, clockMs)],
      ["HSET", `quote:${DELAYED_SYMBOL}`, "json", quoteJson(DELAYED_SYMBOL, DELAYED_REFERENCE_PRICE_CENTS, Date.parse(DELAYED_FRESH_AS_OF))],
    ],
    { db: VALKEY_DB },
  );
}

async function injectBar(input: { readonly stream: string; readonly symbol: string; readonly start: string; readonly bar: Bar }): Promise<void> {
  const { open, high, low, close, volume } = input.bar;
  const tuple = JSON.stringify([Date.parse(input.start), open, high, low, close, volume]);
  await valkeyCommands([["XADD", input.stream, "*", "v", "1", "sym", input.symbol, "b", tuple, "closed", "true"]], { db: VALKEY_DB });
}

test.beforeAll(async () => {
  await withDatabase(async (client) => {
    await seedUsMarket(client);
    for (const { ts, rate } of FX_RATES) {
      await client.query(
        `INSERT INTO fx_rates (pair, ts, rate, source) VALUES ('EURUSD', $1, $2, $3) ON CONFLICT (pair, ts) DO NOTHING`,
        [ts, rate, FX_SOURCE],
      );
    }
  });
  await withDatabase(seedUsSeason);
  await seedValkeyMarketData();
  await waitForSessionSubscribers(VALKEY_DB);
  await assertNoForeignSubscribers(VALKEY_DB);
  await publishReplayClock(VALKEY_DB, Date.parse(CLOCK_FX_EXCHANGE));
});

test.afterAll(async () => {
  await withDatabase(async (client) => {
    await client.query(`DELETE FROM fx_rates WHERE source = $1`, [FX_SOURCE]);
    await startSeasonOn(client, SEASON_UPCOMING_STARTS_ON);
    for (const entry of insertedRows.groups) {
      const [code, symbol] = entry.split("|");
      await client.query(`DELETE FROM instrument_groups WHERE code = $1 AND symbol = $2`, [code, symbol]);
    }
    for (const symbol of insertedRows.latestPrices) {
      await client.query(`DELETE FROM latest_prices WHERE symbol = $1`, [symbol]);
    }
    for (const date of insertedRows.calendars) {
      await client.query(`DELETE FROM trading_calendar WHERE market = 'us' AND date = $1`, [date]);
    }
  });
  await valkeyCommands(
    [
      ["DEL", `quote:${REALTIME_SYMBOL}`, `quote:${DELAYED_SYMBOL}`, `fresh:${REALTIME_SYMBOL}`, `fresh:${DELAYED_SYMBOL}`],
      ["DEL", "market:us:status", "market:us:last_ok", MINUTE_BARS_STREAM, "md:bars:15m"],
    ],
    { db: VALKEY_DB },
  );
});

async function queryRows(sql: string, values: readonly string[]): Promise<readonly Record<string, unknown>[]> {
  return withDatabase(async (client) => (await client.query(sql, [...values])).rows as Record<string, unknown>[]);
}

async function fxOrderPlacedAts(email: string): Promise<readonly number[]> {
  const rows = await queryRows(
    `SELECT f.placed_at FROM fx_orders f
       JOIN paper_accounts a ON a.id = f.account_id JOIN users u ON u.id = a.user_id
      WHERE u.email = $1 ORDER BY f.placed_at`,
    [email],
  );
  return rows.map((row) => (row["placed_at"] as Date).getTime());
}

async function usOrders(email: string, symbol: string): Promise<readonly Record<string, unknown>[]> {
  return queryRows(
    `SELECT o.placed_at, o.status, f.bar_ts, f.price, f.qty
       FROM orders o
       JOIN paper_accounts a ON a.id = o.account_id JOIN users u ON u.id = a.user_id
       LEFT JOIN fills f ON f.order_id = o.id
      WHERE u.email = $1 AND o.symbol = $2 ORDER BY o.placed_at`,
    [email, symbol],
  );
}

async function openInternationalAccount(page: Page): Promise<void> {
  await page.goto("/trade");
  await page.getByRole("button", { name: "Quốc tế" }).click();
  await page.getByRole("button", { name: "Mở tài khoản quốc tế" }).click();
  await expect(page.getByRole("heading", { name: "Ví ngoại tệ & Danh mục" })).toBeVisible();
  await expect(page.getByText("Dữ liệu: Alpaca (IEX/SIP), Yahoo Finance")).toBeVisible();
}

function walletCard(page: Page, currency: string) {
  return page.locator("div.rounded-md", { has: page.getByText(currency, { exact: true }) }).filter({ hasText: "Phong tỏa" });
}

async function placeFxOrder(page: Page, input: { readonly from: string; readonly to: string; readonly amount: string }): Promise<void> {
  await page.getByRole("button", { name: "Đổi tiền", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Đổi tiền ngoại tệ" });
  await dialog.getByLabel("Từ ví").selectOption(input.from);
  await dialog.getByLabel("Sang ví").selectOption(input.to);
  await dialog.getByLabel("Số tiền").fill(input.amount);
  await dialog.getByRole("button", { name: "Xác nhận đổi tiền" }).click();
  await expect(dialog).toHaveCount(0);
}

function fxRow(page: Page, pair: string) {
  return page
    .locator("section", { has: page.getByRole("heading", { name: "Lệnh đổi tiền" }) })
    .locator("tbody tr", { hasText: pair });
}

// FX fills publish no event, so remount the international panel (the query refetches on mount) until the worker's 60 s loop fills it.
async function waitForFxFilled(page: Page, pair: string): Promise<void> {
  await expect(async () => {
    await page.getByRole("button", { name: "Cơ sở" }).click();
    await page.getByRole("button", { name: "Quốc tế" }).click();
    await expect(fxRow(page, pair)).toContainText("Đã khớp", { timeout: FX_REFRESH_INTERVAL_MS });
  }).toPass({ timeout: FX_FILL_TIMEOUT_MS, intervals: [FX_REFRESH_INTERVAL_MS] });
}

async function placeUsOrder(
  page: Page,
  input: { readonly symbol: string; readonly type: "LO" | "Thị trường"; readonly quantity: number; readonly price?: string },
): Promise<void> {
  await page.getByLabel("Mã CK").fill(input.symbol);
  await page.getByRole("button", { name: "Tìm" }).click();
  await expect(page.getByRole("region", { name: `Diễn biến ${input.symbol}` })).toBeVisible();
  await page.getByRole("button", { name: "Mua", exact: true }).click();
  await page.getByRole("button", { name: input.type, exact: true }).click();
  await page.getByLabel("Khối lượng").fill(String(input.quantity));
  if (input.price !== undefined) await page.getByLabel("Giá (USD)").fill(input.price);
  await page.getByRole("button", { name: "Đặt lệnh" }).click();
}

interface DemoContext {
  readonly page: Page;
  readonly email: string;
}

async function exchangeUsdToEur({ page, email }: DemoContext): Promise<void> {
  await placeFxOrder(page, { from: "USD", to: "EUR", amount: "1.000,00" });
  await expect(fxRow(page, "USD → EUR")).toContainText("Đang chờ");
  expect(await fxOrderPlacedAts(email)).toEqual([Date.parse(CLOCK_FX_EXCHANGE)]);
  await waitForFxFilled(page, "USD → EUR");
  // 1.000,00 USD / 1,0850, minus the 10 bps spread, floored to the cent.
  await expect(walletCard(page, "EUR")).toContainText("920,73");
}

async function exchangeEurBack({ page, email }: DemoContext): Promise<void> {
  await publishReplayClock(VALKEY_DB, Date.parse(CLOCK_FX_BACK));
  await placeFxOrder(page, { from: "EUR", to: "USD", amount: "500,00" });
  await expect(fxRow(page, "EUR → USD")).toContainText("Đang chờ");
  expect(await fxOrderPlacedAts(email)).toEqual([Date.parse(CLOCK_FX_EXCHANGE), Date.parse(CLOCK_FX_BACK)]);
  await waitForFxFilled(page, "EUR → USD");
  await expect(walletCard(page, "EUR")).toContainText("420,73");
}

async function fillLimitOrderOnEligibleBarOnly({ page, email }: DemoContext): Promise<void> {
  await publishReplayClock(VALKEY_DB, Date.parse(CLOCK_LIMIT_ORDER));
  await placeUsOrder(page, { symbol: REALTIME_SYMBOL, type: "LO", quantity: LIMIT_QUANTITY, price: "338,65" });
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();
  expect((await usOrders(email, REALTIME_SYMBOL))[0]?.["placed_at"]).toEqual(new Date(CLOCK_LIMIT_ORDER));

  await injectBar({ stream: MINUTE_BARS_STREAM, symbol: REALTIME_SYMBOL, start: STALE_BAR_START, bar: STALE_BAR });
  await waitForStreamDrained(VALKEY_DB, { stream: MINUTE_BARS_STREAM, group: "matcher" });
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();
  expect(await usOrders(email, REALTIME_SYMBOL)).toMatchObject([{ status: "open", bar_ts: null }]);

  await injectBar({ stream: MINUTE_BARS_STREAM, symbol: REALTIME_SYMBOL, start: ELIGIBLE_BAR_START, bar: ELIGIBLE_BAR });
  await expect(page.getByRole("tab", { name: /Đã khớp \(1\)/ })).toBeVisible({ timeout: FILL_TIMEOUT_MS });
  const [order] = await usOrders(email, REALTIME_SYMBOL);
  expect(order).toMatchObject({ status: "filled", price: String(LIMIT_PRICE_CENTS), qty: LIMIT_QUANTITY });
  expect(order?.["bar_ts"]).toEqual(new Date(ELIGIBLE_BAR_START));
}

async function fillMarketOrderOnDelayedBar({ page, email }: DemoContext): Promise<void> {
  await publishReplayClock(VALKEY_DB, Date.parse(CLOCK_MARKET_ORDER));
  await placeUsOrder(page, { symbol: DELAYED_SYMBOL, type: "Thị trường", quantity: MARKET_QUANTITY });
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();

  await injectBar({ stream: "md:bars:15m", symbol: DELAYED_SYMBOL, start: DELAYED_STALE_BAR_START, bar: DELAYED_BAR });
  await waitForStreamDrained(VALKEY_DB, { stream: "md:bars:15m", group: "matcher15" });
  expect(await usOrders(email, DELAYED_SYMBOL)).toMatchObject([{ status: "open", bar_ts: null }]);

  await injectBar({ stream: "md:bars:15m", symbol: DELAYED_SYMBOL, start: DELAYED_BAR_START, bar: DELAYED_BAR });
  await expect(page.getByRole("tab", { name: /Chờ khớp \(0\)/ })).toBeVisible({ timeout: FILL_TIMEOUT_MS });
  const [order] = await usOrders(email, DELAYED_SYMBOL);
  expect(order).toMatchObject({ status: "filled", price: String(MARKET_FILL_PRICE_CENTS), qty: MARKET_QUANTITY });
  expect(order?.["bar_ts"]).toEqual(new Date(DELAYED_BAR_START));
}

async function expectFreshnessAndAttribution(page: Page): Promise<void> {
  const delayedTicket = page.getByRole("region", { name: `Diễn biến ${DELAYED_SYMBOL}` });
  // BR-174: the browser ages the replayed 10:30 ET price on the wall clock, past the hour cap.
  await expect(delayedTicket.getByText("Trễ · giá lúc 10:30 (ET)")).toBeVisible();
  const portfolio = page.locator("section", { has: page.getByRole("heading", { name: "Ví ngoại tệ & Danh mục" }) });
  await expect(portfolio.locator("tbody tr", { hasText: "MSFT" })).toContainText("Trễ · giá lúc");
  await expect(portfolio.locator("tbody tr", { hasText: "AAPL" })).toContainText("Realtime");
  await expect(page.getByText("Dữ liệu: Alpaca (IEX/SIP), Yahoo Finance")).toBeVisible();
  await page.getByLabel("Mã CK").fill(REALTIME_SYMBOL);
  await page.getByRole("button", { name: "Tìm" }).click();
  await expect(page.getByRole("region", { name: `Diễn biến ${REALTIME_SYMBOL}` }).getByText("Realtime")).toBeVisible();
}

async function expectBoardHasNoUsRows(page: Page): Promise<void> {
  await page.goto("/board?group=VN30");
  await expect(page.locator('tr[data-symbol="FPT"]')).toBeVisible();
  await expect(page.locator('tr[data-symbol$=".US"]')).toHaveCount(0);
}

test("international sprint demo: FX exchange, US limit and market fills, freshness and attribution", async ({ page }) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  const { email } = await createVerifiedUser({ prefix: "e2e-intl", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);
  const demo = { page, email };

  await test.step("open the international account", () => openInternationalAccount(page));
  await test.step("exchange 1.000,00 USD to EUR and fill at the first rate after the order", () => exchangeUsdToEur(demo));
  await test.step("exchange back", () => exchangeEurBack(demo));
  await test.step("limit buy stays pending on a bar that started before the order, fills on the next", () =>
    fillLimitOrderOnEligibleBarOnly(demo));
  await test.step("market buy on a delayed symbol fills from a 15m bar", () => fillMarketOrderOnDelayedBar(demo));
  await test.step("freshness badges and attribution are visible", () => expectFreshnessAndAttribution(page));
  await test.step("the board lists no US rows", () => expectBoardHasNoUsRows(page));
});

async function joinUsSeason(page: Page): Promise<void> {
  await page.goto("/seasons");
  await page.getByLabel("Lọc sàn").selectOption("us");
  await page.getByRole("link", { name: US_SEASON_NAME }).click();
  await expect(page.getByText(/Chỉ giao dịch mã Mỹ bằng USD/)).toBeVisible();
  await page.getByRole("button", { name: "Đăng ký", exact: true }).click();
  await expect(page.getByText("Đã tham gia")).toBeVisible();
}

async function expectSingleUsdWallet(page: Page): Promise<void> {
  await page.goto(`/trade?symbol=${REALTIME_SYMBOL}`);
  await expect(page.getByRole("option", { name: `Thi đấu: ${US_SEASON_NAME}` })).toBeAttached();
  await expect(walletCard(page, "USD")).toContainText("100.000,00");
  await expect(walletCard(page, "EUR")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Đổi tiền", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Đặt lại tài khoản" })).toHaveCount(0);
}

async function tradeInSeasonSession({ page, email }: DemoContext): Promise<void> {
  await withDatabase((client) => startSeasonOn(client, SEASON_SESSION_DATE));
  await valkeyCommands([["SET", "market:us:last_ok", CLOCK_SEASON_ORDER]], { db: VALKEY_DB });
  await publishReplayClock(VALKEY_DB, Date.parse(CLOCK_SEASON_ORDER));
  await page.reload();
  await placeUsOrder(page, { symbol: REALTIME_SYMBOL, type: "LO", quantity: LIMIT_QUANTITY, price: "338,65" });
  await expect(page.getByRole("tab", { name: /Chờ khớp \(1\)/ })).toBeVisible();
  await injectBar({ stream: MINUTE_BARS_STREAM, symbol: REALTIME_SYMBOL, start: SEASON_BAR_START, bar: ELIGIBLE_BAR });
  await expect(page.getByRole("tab", { name: /Đã khớp \(1\)/ })).toBeVisible({ timeout: FILL_TIMEOUT_MS });
  expect(await usOrders(email, REALTIME_SYMBOL)).toMatchObject([{ status: "filled", price: String(LIMIT_PRICE_CENTS) }]);
}

async function expectForeignSymbolLocked(page: Page): Promise<void> {
  await page.getByLabel("Mã CK").fill("SAP.DE");
  await page.getByRole("button", { name: "Tìm" }).click();
  await expect(page.getByText(/SAP\.DE không thuộc mùa giải này/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Đặt lệnh" })).toHaveCount(0);
}

test("US season: join, one USD wallet, a fill inside the season and a lock on other markets (BR-199)", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-intl", apiOrigin: API_ORIGIN, webOrigin: WEB_ORIGIN, clientIp: specClientIp(SPEC_CLIENT_ID) });
  await signInPage(page, email);

  await test.step("find the season by market and join it", () => joinUsSeason(page));
  await test.step("the account holds one USD wallet and cannot exchange or reset", () => expectSingleUsdWallet(page));
  await test.step("a limit buy fills in the first season session", () => tradeInSeasonSession({ page, email }));
  await test.step("a XETRA symbol locks the ticket", () => expectForeignSymbolLocked(page));
});
