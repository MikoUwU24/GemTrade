import { defineConfig } from "@playwright/test";

const DEFAULT_WEB_PORT = 5175;
const DEFAULT_API_PORT = 3005;
const WEB_PORT = Number(process.env.PLAYWRIGHT_WEB_PORT ?? DEFAULT_WEB_PORT);
const API_PORT = Number(process.env.PLAYWRIGHT_API_PORT ?? DEFAULT_API_PORT);
const SERVER_START_TIMEOUT_MS = 60_000;
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
const DEFAULT_VALKEY_URL = "redis://localhost:6380/0";
const DEFAULT_SMTP_URL = "smtp://127.0.0.1:1025";
const DEFAULT_DATABASE_URL = "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const E2E_RUN_OCTET_MOD = 200;
const E2E_RUN_OCTET_OFFSET = 10;
const MS_PER_SECOND = 1000;
process.env.E2E_RUN_OCTET ??= String(
  (Math.floor(Date.now() / MS_PER_SECOND) % E2E_RUN_OCTET_MOD) + E2E_RUN_OCTET_OFFSET,
);

export default defineConfig({
  globalSetup: "./e2e/support/seed.ts",
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  testDir: "e2e",
  // Specs with their own config: trading/conditional/calendar (matcher stack), international
  // (matcher stack replaying a past US session), market-pages (own ports), pwa (production preview), edge (Caddy).
  testIgnore: [/(trading|conditional|calendar|international|international-tse|market-pages|pwa|edge)\.spec\.ts/, /support\//],
  workers: 1,
  use: { baseURL: WEB_ORIGIN, browserName: "chromium" },
  webServer: [
    {
      // Requires `pnpm --filter @gemtrade/api build` first.
      command: "node ../api/dist/server.js",
      url: `${API_ORIGIN}/api/v1/instruments?q=FPT&limit=1`,
      env: {
        DATABASE_URL: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
        API_PORT: String(API_PORT),
        VALKEY_URL: process.env.VALKEY_URL ?? DEFAULT_VALKEY_URL,
        SMTP_URL: process.env.SMTP_URL ?? DEFAULT_SMTP_URL,
        // Must equal the browser's Origin or every write is rejected with 403.
        APP_ORIGIN: WEB_ORIGIN,
        // Trust Vite proxy loopback hops so each spec can send its own synthetic CF-Connecting-IP.
        TRUST_PROXY: "127.0.0.0/8,::1",
        NOTIFY_LINK_SECRET:
          process.env.NOTIFY_LINK_SECRET ?? "e2e-test-notify-link-secret-32-chars",
      },
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MS,
    },
    {
      command: `pnpm exec vite --port ${WEB_PORT} --strictPort`,
      url: WEB_ORIGIN,
      env: {
        API_DEV_URL: API_ORIGIN,
      },
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MS,
    },
  ],
});
