// Production-like path (P8.4 prep): browser → Caddy (HTTPS, local CA) → API on the host.
// Users `e2e-edge+*@example.test` stay in the dev DB like the other E2E suites.
import { expect, test, type Page } from "@playwright/test";
import { createVerifiedUser, signInPage } from "./support/users";
import { valkeyCommands } from "./support/valkey";

const EDGE_ORIGIN = "https://localhost:8443";
const DIRECT_API_ORIGIN = "http://127.0.0.1:3007";
const VALKEY_DB = 13;
const SYMBOL = "FPT";
const SNAP_TIMEOUT_MS = 10_000;
const AUTH_BUCKET_CAPACITY = 5;
const HTTP_NO_CONTENT = 204;
const HTTP_TOO_MANY_REQUESTS = 429;
const IP_HALF_RANGE = 125;
const QUOTE_PRICE = 44_900;

// Two distinct TEST-NET-2 addresses, fresh per run so a rerun inside the refill minute starts full.
function testClientIps(): readonly [string, string] {
  const octet = 1 + Math.floor(Math.random() * IP_HALF_RANGE);
  return [`198.51.100.${String(octet)}`, `198.51.100.${String(octet + IP_HALF_RANGE)}`];
}

function waitForQuoteSnap(page: Page): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No q:${SYMBOL} snap through the proxy within ${String(SNAP_TIMEOUT_MS)} ms`)), SNAP_TIMEOUT_MS);
    page.on("websocket", (socket) => {
      if (!socket.url().startsWith("wss://localhost:8443/ws")) return;
      socket.on("framereceived", ({ payload }) => {
        if (typeof payload !== "string") return;
        const frame = JSON.parse(payload) as { t?: string; ch?: string };
        if (frame.t !== "snap" || frame.ch !== `q:${SYMBOL}`) return;
        clearTimeout(timer);
        resolve();
      });
    });
  });
}

test("login through the proxy sets a Secure session cookie", async ({ page, context }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-edge", apiOrigin: DIRECT_API_ORIGIN, webOrigin: EDGE_ORIGIN });
  await signInPage(page, email);

  const session = (await context.cookies(EDGE_ORIGIN)).find((cookie) => cookie.name === "gt_session");
  expect(session?.secure).toBe(true);
  expect(session?.httpOnly).toBe(true);
});

test("the price WebSocket upgrades through the proxy and delivers a quote", async ({ page }) => {
  const quote = { v: 1, sym: SYMBOL, ts: Date.now(), px: QUOTE_PRICE, ref: QUOTE_PRICE, ceil: 48_000, floor: 41_800, open: QUOTE_PRICE, high: QUOTE_PRICE, low: QUOTE_PRICE, chg: 0, chgPct: 0, vol: 1, bid: [], ask: [], session: "CONT" };
  await valkeyCommands([["HSET", `quote:${SYMBOL}`, "json", JSON.stringify(quote)]], { db: VALKEY_DB });
  try {
    const snap = waitForQuoteSnap(page);
    await page.goto(`/symbol/${SYMBOL}`);
    await snap;
  } finally {
    await valkeyCommands([["DEL", `quote:${SYMBOL}`]], { db: VALKEY_DB });
  }
});

test("rate-limit buckets follow the client IP the proxy forwards (RF12)", async ({ request }) => {
  const [clientA, clientB] = testClientIps();
  const forgot = (clientIp: string) =>
    request.post("/api/v1/auth/forgot-password", {
      headers: { origin: EDGE_ORIGIN, "x-test-client-ip": clientIp },
      data: { email: "nobody@example.test" },
    });

  for (let attempt = 0; attempt < AUTH_BUCKET_CAPACITY; attempt += 1) {
    expect((await forgot(clientA)).status()).toBe(HTTP_NO_CONTENT);
  }
  const drained = await forgot(clientA);
  expect(drained.status()).toBe(HTTP_TOO_MANY_REQUESTS);
  expect(((await drained.json()) as { code: string }).code).toBe("RATE_LIMITED");

  expect((await forgot(clientB)).status()).toBe(HTTP_NO_CONTENT);
});

test("the service worker registers on the HTTPS origin", async ({ page }) => {
  await page.goto("/calendar");
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(scope).toBe(`${EDGE_ORIGIN}/`);
});
