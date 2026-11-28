import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";
import { waitForVerificationLink } from "./mailpit";

const DEFAULT_DATABASE_URL = "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const DEFAULT_WEB_PORT = 5175;
const DEFAULT_API_PORT = 3005;
const WEB_PORT = Number(process.env.PLAYWRIGHT_WEB_PORT ?? DEFAULT_WEB_PORT);
const API_PORT = Number(process.env.PLAYWRIGHT_API_PORT ?? DEFAULT_API_PORT);
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
const API_ORIGIN = `http://localhost:${API_PORT}`;
const SYMBOL = "FPT";
const PASSWORD = "E2e-Realtime-Passw0rd!-long";
const SYNC_TIMEOUT_MS = 3000;
const WATCHLIST_SYNC_TIMEOUT_MS = 2000;
const WS_SUB_SETTLE_MS = 300;
const SNAP_TIMEOUT_MS = 10_000;
const APP_WS_PATH = "/ws?v=1";
const BASE_PRICE = 135_000;
const UPDATED_PRICE = 136_500;
const OPEN_PRICE = 134_000;
const HIGH_PRICE = 137_000;
const LOW_PRICE = 133_500;
const VOLUME = 25_000;
const MINUTE_MS = 60_000;

async function publishValkeyCommand(commands: readonly (readonly string[])[]): Promise<void> {
  const { createConnection } = await import("node:net");
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port: 6380 }, () => {
      for (const command of commands) {
        const lines = [`*${command.length}`, ...command.flatMap((part) => [`$${Buffer.byteLength(part)}`, part])];
        socket.write(`${lines.join("\r\n")}\r\n`);
      }
      socket.write("*1\r\n$4\r\nQUIT\r\n");
    });
    socket.on("data", () => undefined);
    socket.on("close", () => resolve());
    socket.on("error", reject);
  });
}

async function ensureSymbolAndBar(): Promise<number> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL });
  await client.connect();
  try {
    const bucketMs = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;
    await client.query(
      `INSERT INTO instrument_groups (code, symbol) VALUES ('VN30', $1) ON CONFLICT DO NOTHING`,
      [SYMBOL],
    );
    await client.query(
      `INSERT INTO ohlcv_1m (symbol, ts, open, high, low, close, volume)
       VALUES ($1, to_timestamp($2 / 1000.0), $3, $4, $5, $6, $7)
       ON CONFLICT (symbol, ts) DO UPDATE SET close = EXCLUDED.close`,
      [SYMBOL, bucketMs, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, BASE_PRICE, VOLUME],
    );
    return bucketMs;
  } finally {
    await client.end();
  }
}

async function createVerifiedUser(): Promise<{ readonly email: string }> {
  const email = `e2e-rt+${Date.now()}@example.test`;
  const registerResponse = await fetch(`${API_ORIGIN}/api/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: WEB_ORIGIN },
    body: JSON.stringify({ email, nickname: "rtuser", password: PASSWORD, acceptTerms: true }),
  });
  expect(registerResponse.ok).toBe(true);
  const link = await waitForVerificationLink(email);
  const token = new URL(link).searchParams.get("token");
  expect(token).toBeTruthy();
  const verifyResponse = await fetch(`${API_ORIGIN}/api/v1/auth/verify-email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: WEB_ORIGIN },
    body: JSON.stringify({ token }),
  });
  expect(verifyResponse.ok).toBe(true);
  return { email };
}

async function signInPage(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill(PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByRole("button", { name: "Đăng xuất" })).toBeVisible();
}

function isSnapFor(payload: string | Buffer, channel: string): boolean {
  if (typeof payload !== "string") return false;
  const frame = JSON.parse(payload) as { t?: string; ch?: string };
  return frame.t === "snap" && frame.ch === channel;
}

/**
 * Resolves once any app socket of the page receives the snapshot for `channel`. The gateway sends
 * a snap only after its Valkey SUBSCRIBE succeeded, so a PUBLISH after this point must arrive live.
 * Listens on every socket because React StrictMode's dev double mount opens and drops a first one.
 * Call it before navigating.
 */
function waitForSnap(page: Page, channel: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`No snap for ${channel} within ${SNAP_TIMEOUT_MS} ms: the gateway never confirmed the sub`)),
      SNAP_TIMEOUT_MS,
    );
    page.on("websocket", (socket) => {
      if (!socket.url().includes(APP_WS_PATH)) return;
      socket.on("framereceived", ({ payload }) => {
        if (!isSnapFor(payload, channel)) return;
        clearTimeout(timer);
        resolve();
      });
    });
  });
}

function makeBarJson(close: number, bucketMs: number): string {
  return JSON.stringify({
    v: 1,
    sym: SYMBOL,
    b: [bucketMs, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, close, VOLUME],
    closed: false,
  });
}

function makeQuoteJson(px: number): string {
  return JSON.stringify({
    v: 1,
    sym: SYMBOL,
    ts: Date.now(),
    px,
    ref: BASE_PRICE,
    ceil: 144_400,
    floor: 125_600,
    open: OPEN_PRICE,
    high: HIGH_PRICE,
    low: LOW_PRICE,
    chg: px - BASE_PRICE,
    chgPct: 1.11,
    vol: VOLUME,
    bid: [],
    ask: [],
    session: "CONT",
  });
}

test("two tabs on /board?group=VN30 converge to the same price within 3s and 1m candle updates live", async ({
  browser,
}) => {
  const bucketMs = await ensureSymbolAndBar();
  await publishValkeyCommand([["HSET", `quote:${SYMBOL}`, "json", makeQuoteJson(BASE_PRICE)]]);

  const contextA: BrowserContext = await browser.newContext();
  const contextB: BrowserContext = await browser.newContext();
  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    const boardSnapA = waitForSnap(pageA, `q:${SYMBOL}`);
    const boardSnapB = waitForSnap(pageB, `q:${SYMBOL}`);
    await pageA.goto("/board?group=VN30");
    await pageB.goto("/board?group=VN30");

    const rowA = pageA.locator(`tr[data-symbol="${SYMBOL}"]`);
    const rowB = pageB.locator(`tr[data-symbol="${SYMBOL}"]`);
    await expect(rowA).toBeVisible();
    await expect(rowB).toBeVisible();
    await Promise.all([boardSnapA, boardSnapB]);

    // PUBLISH without HSET: a late subscribe would get the old snapshot, so only live push passes.
    await publishValkeyCommand([["PUBLISH", `q:${SYMBOL}`, makeQuoteJson(UPDATED_PRICE)]]);

    await expect(rowA).toContainText("136.500", { timeout: SYNC_TIMEOUT_MS });
    await expect(rowB).toContainText("136.500", { timeout: SYNC_TIMEOUT_MS });

    // Earlier runs leave the updated bar in Valkey; reset it so the snap cannot already show it.
    await publishValkeyCommand([["HSET", `bar1m:${SYMBOL}`, "json", makeBarJson(BASE_PRICE, bucketMs)]]);
    const barSnap = waitForSnap(pageA, `bar:${SYMBOL}:1m`);
    await pageA.goto(`/symbol/${SYMBOL}?tf=1m`);
    const legend = pageA.getByLabel("Chú giải");
    await expect(legend).toBeVisible();
    await barSnap;

    await publishValkeyCommand([["PUBLISH", `bar:${SYMBOL}:1m`, makeBarJson(UPDATED_PRICE, bucketMs)]]);

    await expect(legend).toContainText("C 136.500", { timeout: SYNC_TIMEOUT_MS });
  } finally {
    await contextA.close();
    await contextB.close();
    await publishValkeyCommand([["DEL", `quote:${SYMBOL}`, `bar1m:${SYMBOL}`]]);
  }
});

test("5m candle folds the live 1m bar into its forming bucket (BR-23)", async ({ page }) => {
  const bucketMs = await ensureSymbolAndBar();
  try {
    await publishValkeyCommand([["HSET", `bar1m:${SYMBOL}`, "json", makeBarJson(BASE_PRICE, bucketMs)]]);
    const barSnap = waitForSnap(page, `bar:${SYMBOL}:1m`);
    await page.goto(`/symbol/${SYMBOL}?tf=5m`);
    const legend = page.getByLabel("Chú giải");
    await expect(legend).toBeVisible();
    await barSnap;

    await publishValkeyCommand([["PUBLISH", `bar:${SYMBOL}:1m`, makeBarJson(UPDATED_PRICE, bucketMs)]]);

    await expect(legend).toContainText("C 136.500", { timeout: SYNC_TIMEOUT_MS });
  } finally {
    await publishValkeyCommand([["DEL", `bar1m:${SYMBOL}`]]);
  }
});

test("watchlist changes sync across two signed-in tabs within 2s (BR-11)", async ({ browser }) => {
  const { email } = await createVerifiedUser();
  const context = await browser.newContext();
  const tabA = await context.newPage();
  const tabB = await context.newPage();

  await signInPage(tabA, email);
  await tabA.goto(`/symbol/${SYMBOL}`);
  await tabB.goto(`/symbol/${SYMBOL}`);

  const panelA = tabA.getByRole("region", { name: "Danh sách theo dõi" });
  const panelB = tabB.getByRole("region", { name: "Danh sách theo dõi" });
  await expect(panelA).toBeVisible();
  await expect(panelB).toBeVisible();
  await tabB.waitForTimeout(WS_SUB_SETTLE_MS);

  await tabA.getByRole("button", { name: "+ Watchlist" }).click();
  await expect(panelA.getByRole("link", { name: SYMBOL })).toBeVisible();
  await expect(panelB.getByRole("link", { name: SYMBOL })).toBeVisible({
    timeout: WATCHLIST_SYNC_TIMEOUT_MS,
  });

  await context.close();
});
