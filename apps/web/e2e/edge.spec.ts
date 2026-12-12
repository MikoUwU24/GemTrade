// Production-like path (P8.4 prep): browser → Caddy (HTTPS, local CA) → API on the host.
// Users `e2e-edge+*@example.test` stay in the dev DB like the other E2E suites.
import { DEFAULT_CHART_LAYOUT } from "@gemtrade/contracts";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { createVerifiedUser, signInPage } from "./support/users";
import { valkeyCommands } from "./support/valkey";

const EDGE_ORIGIN = "https://localhost:8443";
const DIRECT_API_ORIGIN = "http://127.0.0.1:3007";
const VALKEY_DB = 13;
const SYMBOL = "FPT";
const SNAP_TIMEOUT_MS = 10_000;
const AUTH_BUCKET_CAPACITY = 5;
const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const HTTP_TOO_MANY_REQUESTS = 429;
const IP_HALF_RANGE = 125;
const QUOTE_PRICE = 44_900;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const SEO_SOURCE = "e2e-edge-seo";
const SEO_TITLE = "E2E: FPT & HPG <tăng> (tin kiểm thử)";
const SEO_TITLE_ESCAPED = "E2E: FPT &amp; HPG &lt;tăng&gt; (tin kiểm thử)";

async function withDatabase<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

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

test("chart layouts and CSV exports pass through the proxy with their headers (F-20, F-27, BR-142)", async ({ page }) => {
  const { email } = await createVerifiedUser({ prefix: "e2e-edge", apiOrigin: DIRECT_API_ORIGIN, webOrigin: EDGE_ORIGIN });
  await signInPage(page, email);
  const api = page.request;
  const headers = { origin: EDGE_ORIGIN, "content-type": "application/json" };
  const saved = await api.put(`${EDGE_ORIGIN}/api/v1/chart-layouts/${SYMBOL}`, { headers, data: DEFAULT_CHART_LAYOUT });
  expect(saved.status()).toBe(HTTP_CREATED);
  const read = await api.get(`${EDGE_ORIGIN}/api/v1/chart-layouts/${SYMBOL}`, { headers: { origin: EDGE_ORIGIN } });
  expect(read.status()).toBe(HTTP_OK);
  expect(read.headers()["etag"]).toBe('"1"');

  const accounts = (await (await api.get(`${EDGE_ORIGIN}/api/v1/accounts`, { headers: { origin: EDGE_ORIGIN } })).json()) as { accounts: { id: string; kind: string }[] };
  const baseId = accounts.accounts.find((account) => account.kind === "base")!.id;
  const csv = await api.get(`${EDGE_ORIGIN}/api/v1/accounts/${baseId}/exports/orders.csv`, { headers: { origin: EDGE_ORIGIN } });
  expect(csv.status()).toBe(HTTP_OK);
  expect(csv.headers()["content-disposition"]).toMatch(/^attachment; filename="gemtrade-orders-/);
  expect((await csv.text()).startsWith("﻿")).toBe(true);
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

test.describe("public pages through the proxy (BR-159)", () => {
  test.beforeAll(async () => {
    await withDatabase(async (client) => {
      await client.query("DELETE FROM news_sources WHERE id = $1", [SEO_SOURCE]);
      await client.query(
        "INSERT INTO news_sources (id, name, region, feed_url, language) VALUES ($1, 'Nguồn E2E', 'vn', 'https://feed.test/e2e-edge.rss', 'vi')",
        [SEO_SOURCE],
      );
      await client.query(
        "INSERT INTO news_items (source_id, region, url, title, title_key, language, published_at, fetched_at)" +
          " VALUES ($1, 'vn', 'https://news.test/e2e-edge-seo', $2, 'e2e edge seo', 'vi', now(), now())",
        [SEO_SOURCE, SEO_TITLE],
      );
    });
  });

  test.afterAll(async () => {
    await withDatabase((client) => client.query("DELETE FROM news_sources WHERE id = $1", [SEO_SOURCE]));
  });

  test("/ and /news carry head tags and an escaped headline without JavaScript", async ({ request }) => {
    const home = await request.get(`${EDGE_ORIGIN}/`);
    const homeHtml = await home.text();
    expect(home.headers()["content-type"]).toContain("text/html");
    expect(homeHtml).toContain('<meta property="og:title" content="GemTrade — Toàn cảnh thị trường chứng khoán Việt Nam" />');
    expect(homeHtml).toContain(`<link rel="canonical" href="${EDGE_ORIGIN}/" />`);
    expect(homeHtml).toContain(SEO_TITLE_ESCAPED);

    const news = await (await request.get(`${EDGE_ORIGIN}/news`)).text();
    expect(news).toContain("<title>Tin tức thị trường — GemTrade</title>");
    expect(news).toContain(SEO_TITLE_ESCAPED);

    const asset = await request.get(`${EDGE_ORIGIN}/og-image.png`);
    expect(asset.headers()["content-type"]).toBe("image/png");
  });
});


// F-30 / BR-159: the blog list and a post are served with head tags through Caddy, without JavaScript.
test.describe("blog pages through the proxy", () => {
  const BLOG_SLUG = `e2e-edge-blog-${String(Date.now())}`;
  const BLOG_TITLE = "E2E: Bài blog qua proxy (bài kiểm thử)";

  test.beforeAll(async () => {
    await withDatabase((client) =>
      client.query(
        "INSERT INTO blog_posts (slug, title, summary, body_md, category, status, publish_at)" +
          " VALUES ($1, $2, 'Tóm tắt kiểm thử', 'Nội dung kiểm thử', 'guide', 'scheduled', now() - interval '1 minute')",
        [BLOG_SLUG, BLOG_TITLE],
      ),
    );
  });

  test.afterAll(async () => {
    await withDatabase((client) => client.query("DELETE FROM blog_posts WHERE slug = $1", [BLOG_SLUG]));
  });

  test("/blog and /blog/<slug> return 200 with og:title", async ({ request }) => {
    const list = await request.get(`${EDGE_ORIGIN}/blog`);
    expect(list.status()).toBe(HTTP_OK);
    const listHtml = await list.text();
    expect(listHtml).toContain('<meta property="og:title"');
    expect(listHtml).toContain(`/blog/${BLOG_SLUG}`);

    const post = await request.get(`${EDGE_ORIGIN}/blog/${BLOG_SLUG}`);
    expect(post.status()).toBe(HTTP_OK);
    expect(await post.text()).toContain(`<meta property="og:title" content="${BLOG_TITLE} — GemTrade" />`);
  });
});
