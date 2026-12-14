import { type NotificationChannel, TRADE_ORDERS_CHANNEL } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createSmtpMailer } from "@gemtrade/mailer";
import { loadRuleSet } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";

import { loadWorkerConfig } from "./config.js";
import { createEodJobs } from "./eod/jobs.js";
import { buildJobsServer } from "./eod/server.js";
import { DEFAULT_FX_POLL_MS, startFxLoop } from "./fx/fx-loop.js";
import { runMatcher } from "./matcher/matcher.js";
import { createWorkerMetrics, pollStreamConsumerLag } from "./metrics/registry.js";
import { type MetricsServerHandle, startMetricsServer } from "./metrics/server.js";
import { startNotifierLoop } from "./notifier/dispatch.js";
import { createPushChannelSender, createWebPushSender } from "./notifier/push.js";
import { type ChannelSender, createEmailChannelSender } from "./notifier/send.js";
import {
  createTelegramApiSendMessage,
  createTelegramChannelSender,
  runTelegramBotSafely,
  startTelegramBot,
} from "./notifier/telegram.js";
import { publishFxOrderChanged, type WorkerLogger } from "./publish.js";
import { seedFuturesMarkBook } from "./risk/futures-mark-book.js";
import { createRulesMemo } from "./rules-memo.js";

const log: WorkerLogger = {
  info: (data, message) => console.log(JSON.stringify({ level: "info", message, data })),
  warn: (data, message) => console.warn(JSON.stringify({ level: "warn", message, data })),
  error: (data, message) => console.error(JSON.stringify({ level: "error", message, data })),
  debug: () => undefined,
};

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

const config = loadWorkerConfig();
const db = createDb(config.databaseUrl);
const redis = new Redis(config.valkeyUrl);
const subscriber = new Redis(config.valkeyUrl);
const getRules = createRulesMemo({ load: (tradingDate) => loadRuleSet(db, tradingDate), log });
const now = () => new Date();

redis.on("error", (error: unknown) => log.error({ err: error }, "valkey connection error"));
subscriber.on("error", (error: unknown) => log.error({ err: error }, "valkey subscriber error"));

const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log.info({ signal }, "worker shutting down");
    controller.abort();
  });
}

const LAG_POLL_INTERVAL_MS = 15_000;

const loops: Promise<void>[] = [];
let jobsServer: FastifyInstance | null = null;
let metricsServer: MetricsServerHandle | null = null;
let lagTimer: ReturnType<typeof setInterval> | null = null;

const metrics = createWorkerMetrics();

try {
  metricsServer = await startMetricsServer({
    host: config.metricsHost,
    port: config.metricsPort,
    registry: metrics.registry,
    onError: (error) => log.error({ err: error }, "failed to collect worker metrics"),
  });
  log.info({ host: config.metricsHost, port: metricsServer.port }, "worker metrics server listening");
  if (config.jobs !== null) {
    const jobs = createEodJobs({ db, redis, rules: getRules, now, log, channels: { tradeOrders: TRADE_ORDERS_CHANNEL } });
    jobsServer = buildJobsServer({
      jobs,
      token: config.jobs.token,
      log,
      onJobDuration: (job, durationSeconds) => {
        metrics.eodJobDurationSeconds.observe({ job }, durationSeconds);
      },
    });
    await jobsServer.listen({ host: config.jobs.host, port: config.jobs.port });
    log.info({ host: config.jobs.host, port: config.jobs.port }, "eod jobs server listening");
  }
  const marks = config.roles.includes("matcher") ? await seedFuturesMarkBook(db) : null;
  if (config.notifier !== null) {
    const mailer = createSmtpMailer({ smtpUrl: config.notifier.smtpUrl, from: config.notifier.mailFrom });
    const senders = new Map<NotificationChannel, ChannelSender>([["email", createEmailChannelSender(mailer)]]);
    if (config.notifier.telegramBotToken !== undefined) {
      const telegramBotToken = config.notifier.telegramBotToken;
      const sendMessage = createTelegramApiSendMessage(telegramBotToken);
      senders.set("telegram", createTelegramChannelSender({ db, sendMessage }));
      loops.push(
        runTelegramBotSafely(
          () =>
            startTelegramBot({
              token: telegramBotToken,
              db,
              now,
              log,
              signal: controller.signal,
            }),
          log,
        ),
      );
    }
    if (config.notifier.vapid !== undefined) {
      const sendPush = createWebPushSender(config.notifier.vapid);
      senders.set(
        "push",
        createPushChannelSender({ db, sendPush, appOrigin: config.notifier.appOrigin }),
      );
    }
    log.info({ pollMs: config.notifier.pollMs }, "notifier loop starting");
    loops.push(
      startNotifierLoop(
        {
          db,
          now,
          log,
          sender: {
            db,
            now,
            log,
            senders,
            appOrigin: config.notifier.appOrigin,
            notifyLinkSecret: config.notifier.notifyLinkSecret,
            onDeliveryResult: ({ channel, result }) => {
              metrics.notificationsSentTotal.inc({ channel, result });
            },
          },
        },
        { pollMs: config.notifier.pollMs, signal: controller.signal },
      ),
    );
  }
  if (marks !== null) {
    lagTimer = setInterval(() => {
      pollStreamConsumerLag(redis, metrics, log).catch((error: unknown) => {
        log.warn({ err: error }, "stream consumer lag poll failed");
      });
    }, LAG_POLL_INTERVAL_MS);
    lagTimer.unref();
    loops.push(
      runMatcher(
        { db, redis, subscriber, rules: getRules, now, marketClockMode: config.marketClock, consumer: config.consumer, log, channels: { tradeOrders: TRADE_ORDERS_CHANNEL }, marks },
        controller.signal,
      ),
      startFxLoop(
        { db, now, log, publish: (event) => publishFxOrderChanged({ redis, event, log }) },
        { pollMs: DEFAULT_FX_POLL_MS, signal: controller.signal },
      ),
    );
  }
  if (loops.length > 0) {
    await Promise.all(loops);
  } else {
    await waitForAbort(controller.signal);
  }
} finally {
  controller.abort();
  if (lagTimer !== null) clearInterval(lagTimer);
  await Promise.allSettled(loops);
  if (jobsServer !== null) await jobsServer.close();
  if (metricsServer !== null) await metricsServer.close();
  subscriber.disconnect();
  await redis.quit();
  await closeDb(db);
}
