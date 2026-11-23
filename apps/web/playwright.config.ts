import { defineConfig } from "@playwright/test";

const WEB_PORT = 5173;
const API_PORT = 3001;
const SERVER_START_TIMEOUT_MS = 60_000;
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
const DEFAULT_VALKEY_URL = "redis://localhost:6380/0";
const DEFAULT_SMTP_URL = "smtp://localhost:1025";
const DEFAULT_DATABASE_URL = "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";

export default defineConfig({
  testDir: "e2e",
  use: { baseURL: WEB_ORIGIN, browserName: "chromium" },
  webServer: [
    {
      // Requires `pnpm --filter @gemtrade/api build` first.
      command: "node ../api/dist/server.js",
      url: `http://localhost:${API_PORT}/api/v1/instruments?q=FPT&limit=1`,
      env: {
        DATABASE_URL: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
        API_PORT: String(API_PORT),
        VALKEY_URL: process.env.VALKEY_URL ?? DEFAULT_VALKEY_URL,
        SMTP_URL: process.env.SMTP_URL ?? DEFAULT_SMTP_URL,
        // Must equal the browser's Origin or every write is rejected with 403.
        APP_ORIGIN: WEB_ORIGIN,
      },
      reuseExistingServer: true,
      timeout: SERVER_START_TIMEOUT_MS,
    },
    {
      command: `pnpm exec vite --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: true,
      timeout: SERVER_START_TIMEOUT_MS,
    },
  ],
});
