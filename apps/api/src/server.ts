import { readFileSync } from "node:fs";

import { closeDb, createDb } from "@gemtrade/db";
import { ReplayMarketClock } from "@gemtrade/trading-core";
import { Redis } from "ioredis";

import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createSmtpMailer } from "@gemtrade/mailer";
import { createApiMetrics } from "./metrics/registry.js";
import { startMetricsServer } from "./metrics/server.js";
import { attachReplayClock } from "./replay-clock.js";
import { isUsableIndexTemplate } from "./seo/page.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
const redis = new Redis(config.valkeyUrl);
const rateLimitRedis = new Redis(config.valkeyUrl, {
  enableOfflineQueue: false,
  maxRetriesPerRequest: 0,
});
const subscriber = new Redis(config.valkeyUrl);
const replaySubscriber = config.marketClock === "replay" ? new Redis(config.valkeyUrl) : null;
const replayClock = config.marketClock === "replay" ? new ReplayMarketClock() : null;
const mailer = createSmtpMailer({ smtpUrl: config.smtpUrl, from: config.mailFrom });
const metrics = createApiMetrics();
const indexHtml = config.webIndexHtmlPath === undefined ? undefined : readFileSync(config.webIndexHtmlPath, "utf8");
if (indexHtml !== undefined && !isUsableIndexTemplate(indexHtml)) {
  throw new Error(`WEB_INDEX_HTML ${String(config.webIndexHtmlPath)} has no <title> or empty <div id="root">; point it at the built apps/web/dist/index.html`);
}
const app = buildApp(
  {
    db,
    redis,
    rateLimitRedis,
    subscriber,
    mailer,
    clock: () => new Date(),
    marketClock: replayClock === null ? () => new Date() : () => replayClock.now(),
    appOrigin: config.appOrigin,
    notifyLinkSecret: config.notifyLinkSecret,
    ...(config.telegramBotUsername === undefined
      ? {}
      : { telegramBotUsername: config.telegramBotUsername }),
    ...(config.vapidPublicKey === undefined
      ? {}
      : { vapidPublicKey: config.vapidPublicKey }),
    ...(indexHtml === undefined ? {} : { indexHtml }),
  },
  {
    logger: true,
    secureCookies: config.production,
    trustProxy: config.trustProxy,
    wsAllowMissingOrigin: config.wsAllowMissingOrigin,
    metrics,
  },
);
const metricsServer = await startMetricsServer({
  host: config.metricsHost,
  port: config.metricsPort,
  registry: metrics.registry,
  onError: (error) => app.log.error({ err: error }, "failed to collect api metrics"),
});
app.log.info({ host: config.metricsHost, port: metricsServer.port }, "api metrics server listening");
if (replaySubscriber !== null && replayClock !== null) {
  replaySubscriber.on("error", (error: unknown) =>
    app.log.error({ err: error }, "valkey replay clock subscriber error"),
  );
  await attachReplayClock({ clock: replayClock, connection: replaySubscriber, log: app.log });
}
redis.on("error", (error: unknown) => app.log.error({ err: error }, "valkey connection error"));
rateLimitRedis.on("error", (error: unknown) =>
  app.log.warn({ err: error }, "valkey rate-limit connection error"),
);
subscriber.on("error", (error: unknown) => app.log.error({ err: error }, "valkey subscriber error"));
app.addHook("onClose", async () => {
  await metricsServer.close();
  replaySubscriber?.disconnect();
  subscriber.disconnect();
  rateLimitRedis.disconnect();
  await redis.quit();
  await closeDb(db);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "shutting down");
    app.close().catch((error: unknown) => {
      app.log.error({ err: error }, "shutdown failed");
      process.exitCode = 1;
    });
  });
}

try {
  await app.listen({ port: config.port, host: "0.0.0.0" });
} catch (error) {
  await app.close();
  throw error;
}
