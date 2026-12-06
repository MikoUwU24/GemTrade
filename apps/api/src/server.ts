import { closeDb, createDb } from "@gemtrade/db";
import { ReplayMarketClock } from "@gemtrade/trading-core";
import { Redis } from "ioredis";

import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createSmtpMailer } from "@gemtrade/mailer";
import { attachReplayClock } from "./replay-clock.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
const redis = new Redis(config.valkeyUrl);
const subscriber = new Redis(config.valkeyUrl);
const replaySubscriber = config.marketClock === "replay" ? new Redis(config.valkeyUrl) : null;
const replayClock = config.marketClock === "replay" ? new ReplayMarketClock() : null;
const mailer = createSmtpMailer({ smtpUrl: config.smtpUrl, from: config.mailFrom });
const app = buildApp(
  {
    db,
    redis,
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
  },
  {
    logger: true,
    secureCookies: config.production,
    trustProxy: config.trustProxy,
    wsAllowMissingOrigin: config.wsAllowMissingOrigin,
  },
);
if (replaySubscriber !== null && replayClock !== null) {
  replaySubscriber.on("error", (error: unknown) =>
    app.log.error({ err: error }, "valkey replay clock subscriber error"),
  );
  await attachReplayClock({ clock: replayClock, connection: replaySubscriber, log: app.log });
}
redis.on("error", (error: unknown) => app.log.error({ err: error }, "valkey connection error"));
subscriber.on("error", (error: unknown) => app.log.error({ err: error }, "valkey subscriber error"));
app.addHook("onClose", async () => {
  replaySubscriber?.disconnect();
  subscriber.disconnect();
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

await app.listen({ port: config.port, host: "0.0.0.0" });
