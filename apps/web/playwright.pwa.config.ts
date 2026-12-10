import { defineConfig } from "@playwright/test";

// Service workers only register in a production build (main.tsx), so this suite runs against
// `vite preview`. No API runs here: the specs stub every /api call they make.
const PREVIEW_PORT = 4177;
const PREVIEW_ORIGIN = `http://localhost:${String(PREVIEW_PORT)}`;
const BUILD_AND_PREVIEW_TIMEOUT_MS = 180_000;

export default defineConfig({
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  testDir: "e2e",
  testMatch: /pwa\.spec\.ts/,
  workers: 1,
  use: { baseURL: PREVIEW_ORIGIN, browserName: "chromium", serviceWorkers: "allow" },
  webServer: {
    command: `pnpm exec vite build && pnpm exec vite preview --port ${String(PREVIEW_PORT)} --strictPort`,
    url: `${PREVIEW_ORIGIN}/manifest.webmanifest`,
    reuseExistingServer: false,
    timeout: BUILD_AND_PREVIEW_TIMEOUT_MS,
  },
});
