import { defineConfig } from "@playwright/test";

const WEB_PORT = 5173;
const API_PORT = 3001;
const SERVER_START_TIMEOUT_MS = 60_000;
const DEFAULT_DATABASE_URL = "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";

export default defineConfig({
  testDir: "e2e",
  use: { baseURL: `http://localhost:${WEB_PORT}`, browserName: "chromium" },
  webServer: [
    {
      // Requires `pnpm --filter @gemtrade/api build` first.
      command: "node ../api/dist/server.js",
      url: `http://localhost:${API_PORT}/api/v1/instruments?q=FPT&limit=1`,
      env: { DATABASE_URL: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL, API_PORT: String(API_PORT) },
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
