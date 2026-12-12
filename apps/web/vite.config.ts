import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const API_DEV_URL = process.env.API_DEV_URL ?? "http://127.0.0.1:3001";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    proxy: {
      "/api": API_DEV_URL,
      "/ws": { target: API_DEV_URL, ws: true },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["src/jsdom-storage.setup.ts", "src/testing-library.setup.ts"],
    // e2e/support holds node-side helpers for the Playwright specs; their unit tests run here.
    include: ["src/**/*.test.{ts,tsx}", "e2e/support/**/*.test.ts"],
    exclude: ["e2e/*.spec.ts", "node_modules/**"],
  },
});
