import { defineConfig } from "@playwright/test";

const WEB_PORT = 5178;
const API_PORT = 3009;
const WORKER_JOBS_PORT = 8099;
const WORKER_METRICS_PORT = 9467;
const SERVER_START_TIMEOUT_MS = 60_000;
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
const VALKEY_URL = "redis://localhost:6380/13";
const SMTP_URL = "smtp://127.0.0.1:1025";
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const INTERNAL_JOBS_TOKEN = "e2e-tse-internal-jobs-token-40-chars-okayy";

// Own stack (ports and processes) beside international.spec: the replay clock only moves forward, and
// this spec replays the Tokyo session of 2026-06-02, which is earlier than that spec's New York session.
export default defineConfig({
  globalSetup: "./e2e/support/seed.ts",
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  testDir: "e2e",
  testMatch: /international-tse\.spec\.ts/,
  workers: 1,
  use: { baseURL: WEB_ORIGIN, browserName: "chromium" },
  webServer: [
    {
      command: "node ../api/dist/server.js",
      url: `${API_ORIGIN}/api/v1/instruments?q=FPT&limit=1`,
      env: {
        DATABASE_URL,
        API_PORT: String(API_PORT),
        VALKEY_URL,
        SMTP_URL,
        APP_ORIGIN: WEB_ORIGIN,
        TRUST_PROXY: "127.0.0.0/8,::1",
        MARKET_CLOCK: "replay",
        NOTIFY_LINK_SECRET:
          process.env.NOTIFY_LINK_SECRET ?? "e2e-test-notify-link-secret-32-chars",
      },
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MS,
    },
    {
      command: "node ../worker/dist/main.js",
      url: `http://127.0.0.1:${WORKER_JOBS_PORT}/healthz`,
      env: {
        DATABASE_URL,
        VALKEY_URL,
        MARKET_CLOCK: "replay",
        WORKER_ROLES: "matcher,eod",
        WORKER_CONSUMER: "e2e-intl-tse",
        INTERNAL_JOBS_PORT: String(WORKER_JOBS_PORT),
        INTERNAL_JOBS_TOKEN,
        METRICS_PORT: String(WORKER_METRICS_PORT),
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
