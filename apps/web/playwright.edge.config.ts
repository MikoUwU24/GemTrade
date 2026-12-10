import { createHash, X509Certificate } from "node:crypto";
import { dirname, resolve } from "node:path";
import { connect } from "node:tls";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

// Production-like check (P8.4 prep): the built SPA and the API are reached only through the local
// Caddy `edge` profile on https://localhost:8443 (`pnpm e2e:edge` builds the web and starts Caddy).
// The API runs on the host with production cookies and trusts the Docker networks Caddy connects from.
const API_PORT = 3007;
const WEB_INDEX_HTML = resolve(dirname(fileURLToPath(import.meta.url)), "dist/index.html");
const EDGE_ORIGIN = "https://localhost:8443";
const API_ORIGIN = `http://127.0.0.1:${String(API_PORT)}`;
const SERVER_START_TIMEOUT_MS = 60_000;
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
// Docker Desktop and Linux bridge ranges; local test config only, never a production value.
const DOCKER_PROXY_RANGES = "127.0.0.1,::1,172.16.0.0/12,192.168.0.0/16,10.0.0.0/8";

const EDGE_PORT = 8443;

/**
 * Service workers refuse an untrusted certificate even with ignoreHTTPSErrors. Rather than install
 * Caddy's local CA into the OS store, this test browser alone trusts the key of the certificate
 * Caddy serves right now (Chromium matches the leaf, and Caddy renews it every few hours).
 */
async function caddyLeafSpkiHash(): Promise<string | undefined> {
  return new Promise((resolve) => {
    // Reads the untrusted local cert only to pin its key; the browser then trusts that one key, nothing else.
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
    const socket = connect({ host: "127.0.0.1", port: EDGE_PORT, servername: "localhost", rejectUnauthorized: false }, () => {
      const certificate = new X509Certificate(socket.getPeerCertificate().raw);
      socket.end();
      const spki = certificate.publicKey.export({ type: "spki", format: "der" });
      resolve(createHash("sha256").update(spki).digest("base64"));
    });
    socket.on("error", (error) => {
      console.warn(`Caddy is not answering on :${String(EDGE_PORT)}; start it with pnpm e2e:edge`, error);
      resolve(undefined);
    });
  });
}

const spkiHash = await caddyLeafSpkiHash();

export default defineConfig({
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  testDir: "e2e",
  testMatch: /(edge|pwa)\.spec\.ts/,
  workers: 1,
  use: {
    baseURL: EDGE_ORIGIN,
    browserName: "chromium",
    ignoreHTTPSErrors: true,
    serviceWorkers: "allow",
    launchOptions: { args: spkiHash === undefined ? [] : [`--ignore-certificate-errors-spki-list=${spkiHash}`] },
  },
  webServer: {
    command: "node ../api/dist/server.js",
    url: `${API_ORIGIN}/api/v1/instruments?q=FPT&limit=1`,
    env: {
      NODE_ENV: "production",
      DATABASE_URL,
      API_PORT: String(API_PORT),
      METRICS_PORT: "9474",
      VALKEY_URL: "redis://localhost:6380/13",
      SMTP_URL: "smtp://127.0.0.1:1025",
      APP_ORIGIN: EDGE_ORIGIN,
      TRUST_PROXY: DOCKER_PROXY_RANGES,
      NOTIFY_LINK_SECRET: process.env.NOTIFY_LINK_SECRET ?? "e2e-test-notify-link-secret-32-chars",
      // BR-159: Caddy routes /, /news and /market to GET /api/v1/page/* built from this file.
      WEB_INDEX_HTML: WEB_INDEX_HTML,
    },
    reuseExistingServer: false,
    timeout: SERVER_START_TIMEOUT_MS,
  },
});
