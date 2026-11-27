import { closeDb, createDb } from "@gemtrade/db";
import { Redis } from "ioredis";

import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createSmtpMailer } from "./mail/smtp-mailer.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
const redis = new Redis(config.valkeyUrl);
const subscriber = new Redis(config.valkeyUrl);
const mailer = createSmtpMailer({ smtpUrl: config.smtpUrl, from: config.mailFrom });
const app = buildApp(
  { db, redis, subscriber, mailer, clock: () => new Date(), appOrigin: config.appOrigin },
  {
    logger: true,
    secureCookies: config.production,
    trustProxy: config.trustProxy,
    wsAllowMissingOrigin: config.wsAllowMissingOrigin,
  },
);
redis.on("error", (error: unknown) => app.log.error({ err: error }, "valkey connection error"));
subscriber.on("error", (error: unknown) => app.log.error({ err: error }, "valkey subscriber error"));
app.addHook("onClose", async () => {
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
