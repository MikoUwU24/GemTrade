import { defineConfig } from "@playwright/test";

const WEB_PORT = 5179;
const API_PORT = 3010;
const SERVER_START_TIMEOUT_MS = 60_000;
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";

// Own ports and Valkey db: the pages are read-only, so this stack has the live clock and no worker.
export default defineConfig({
  globalSetup: "./e2e/support/seed.ts",
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  testDir: "e2e",
  testMatch: /market-pages\.spec\.ts/,
  workers: 1,
  use: { baseURL: WEB_ORIGIN, browserName: "chromium" },
  webServer: [
    {
      command: "node ../api/dist/server.js",
      url: `${API_ORIGIN}/api/v1/instruments?q=FPT&limit=1`,
      env: {
        DATABASE_URL,
        API_PORT: String(API_PORT),
        VALKEY_URL: "redis://localhost:6380/13",
        SMTP_URL: "smtp://127.0.0.1:1025",
        APP_ORIGIN: WEB_ORIGIN,
        TRUST_PROXY: "127.0.0.0/8,::1",
        NOTIFY_LINK_SECRET: process.env.NOTIFY_LINK_SECRET ?? "e2e-test-notify-link-secret-32-chars",
      },
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MS,
    },
    {
      command: `pnpm exec vite --port ${WEB_PORT} --strictPort`,
      url: WEB_ORIGIN,
      env: { API_DEV_URL: API_ORIGIN },
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MS,
    },
  ],
});
