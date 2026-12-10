// F-28 / BR-145 against a production build: installable manifest, an active service worker,
// API responses never served from a cache (RF11) and the offline page for navigations.
import { expect, test, type Page } from "@playwright/test";

const MARKER_PATH = "/api/v1/instruments?q=RF11";
const MARKER = { marker: "rf11-cached-api-response" };
const CONTROL_TIMEOUT_MS = 10_000;

interface ManifestIcon {
  readonly sizes: string;
  readonly purpose?: string;
}

async function waitForControllingWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // clients.claim() makes the active worker control this page without a reload.
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: CONTROL_TIMEOUT_MS }).toBe(true);
}

test("serves an installable manifest with 192 and 512 icons", async ({ request }) => {
  const response = await request.get("/manifest.webmanifest");
  expect(response.ok()).toBe(true);
  const manifest = (await response.json()) as { display: string; lang: string; icons: readonly ManifestIcon[] };

  expect(manifest.display).toBe("standalone");
  expect(manifest.lang).toBe("vi");
  expect(manifest.icons.map((icon) => icon.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
  expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
  for (const path of ["/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png"]) {
    const icon = await request.get(path);
    expect(icon.headers()["content-type"]).toBe("image/png");
  }
});

test("never answers an API request from a cache once offline (RF11)", async ({ page, context }) => {
  await context.route("**/api/v1/instruments?q=RF11", (route) => route.fulfill({ json: MARKER }));
  await page.goto("/calendar");
  await waitForControllingWorker(page);

  const online = await page.evaluate(async (path) => (await fetch(path)).json(), MARKER_PATH);
  expect(online).toEqual(MARKER);

  await context.unroute("**/api/v1/instruments?q=RF11");
  await context.setOffline(true);
  const offline = await page.evaluate(async (path) => {
    try {
      const response = await fetch(path);
      return { status: response.status, body: await response.text() };
    } catch (error) {
      return { error: error instanceof Error ? error.name : String(error) };
    }
  }, MARKER_PATH);

  expect(offline).toEqual({ error: "TypeError" });
});

test("shows the offline page for a navigation without network", async ({ page, context }) => {
  await page.goto("/calendar");
  await waitForControllingWorker(page);

  await context.setOffline(true);
  await page.goto("/trade");

  await expect(page.getByRole("heading", { name: "Mất kết nối" })).toBeVisible();
  await expect(page.getByText("GemTrade cần mạng để hiển thị giá và đặt lệnh.")).toBeVisible();
});
