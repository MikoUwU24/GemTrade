import type { NotificationChannel } from "@gemtrade/contracts";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it } from "vitest";

import type { EodJobRegistry } from "../eod/jobs.js";
import { buildJobsServer } from "../eod/server.js";
import { BARS_15M_STREAM, BARS_STREAM, MATCHER_15M_GROUP, MATCHER_GROUP } from "../matcher/bar-stream.js";
import type { WorkerLogger } from "../publish.js";
import { createWorkerMetrics, pollStreamConsumerLag } from "./registry.js";
import { startMetricsServer, type MetricsServerHandle } from "./server.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const DEFAULT_HOST = "127.0.0.1";
const TOKEN_LEN = 32;
const TOKEN = "x".repeat(TOKEN_LEN);
const SAMPLE_LAG = 7;
const SAMPLE_LAG_15M = 3;
const SAMPLE_ENTRIES_READ = 10;

const silentLog: WorkerLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop();
    if (close !== undefined) await close();
  }
});

function makeJobsRegistry(): EodJobRegistry {
  const ok = (job: keyof EodJobRegistry) => async (tradingDate: string) => ({
    job,
    tradingDate,
    status: "success" as const,
    rows: 1,
    detail: {},
  });
  return {
    ["settle-t2"]: ok("settle-t2"),
    ["apply-corporate-actions"]: ok("apply-corporate-actions"),
    ["expire-instruments"]: ok("expire-instruments"),
    ["mark-to-market"]: ok("mark-to-market"),
    ["reconcile-ledger"]: ok("reconcile-ledger"),
    ["screen-diff"]: ok("screen-diff"),
    ["expire-conditional-orders"]: ok("expire-conditional-orders"),
    ["calendar-reminders"]: ok("calendar-reminders"),
    ["purge-deleted-users"]: ok("purge-deleted-users"),
    ["apply-us-corporate-actions"]: ok("apply-us-corporate-actions"),
    ["apply-eu-corporate-actions"]: ok("apply-eu-corporate-actions"),
    ["apply-tse-corporate-actions"]: ok("apply-tse-corporate-actions"),
  };
}

describe("Worker metrics server", () => {
  it("binds strictly to 127.0.0.1 and exposes notifications_sent_total and eod_job_duration_seconds", async () => {
    const metrics = createWorkerMetrics();
    const server: MetricsServerHandle = await startMetricsServer({ port: 0, registry: metrics.registry });
    closers.push(() => server.close());

    const address = server.server.address();
    expect(typeof address).toBe("object");
    if (typeof address === "object" && address !== null) {
      expect(address.address).toBe(DEFAULT_HOST);
    }

    const channel: NotificationChannel = "email";
    metrics.notificationsSentTotal.inc({ channel, result: "sent" });
    metrics.notificationsSentTotal.inc({ channel: "telegram", result: "failed" });

    const jobsServer = buildJobsServer({
      jobs: makeJobsRegistry(),
      token: TOKEN,
      log: silentLog,
      onJobDuration: (job, durationSeconds) => {
        metrics.eodJobDurationSeconds.observe({ job }, durationSeconds);
      },
    });
    closers.push(() => jobsServer.close());

    const jobResponse = await jobsServer.inject({
      method: "POST",
      url: "/internal/jobs/settle-t2",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { tradingDate: "2026-11-24" },
    });
    expect(jobResponse.statusCode).toBe(HTTP_OK);

    const response = await fetch(`http://${DEFAULT_HOST}:${String(server.port)}/metrics`);
    expect(response.status).toBe(HTTP_OK);
    const body = await response.text();
    expect(body).toContain('notifications_sent_total{channel="email",result="sent"} 1');
    expect(body).toContain('notifications_sent_total{channel="telegram",result="failed"} 1');
    expect(body).toContain('eod_job_duration_seconds_count{job="settle-t2"} 1');

    const otherResponse = await fetch(`http://${DEFAULT_HOST}:${String(server.port)}/healthz`);
    expect(otherResponse.status).toBe(HTTP_NOT_FOUND);
  });
});

function makeGroupInfo(group: string, lag: number) {
  return [
    [
      "name", group, "consumers", 1, "pending", 0,
      "last-delivered-id", "1700000000000-0", "entries-read", SAMPLE_ENTRIES_READ, "lag", lag,
    ],
  ];
}

function makeValidLagRedis(): Redis {
  return {
    xinfo: async (subcommand: string, stream: string) => {
      expect(subcommand).toBe("GROUPS");
      if (stream === BARS_STREAM) return makeGroupInfo(MATCHER_GROUP, SAMPLE_LAG);
      expect(stream).toBe(BARS_15M_STREAM);
      return makeGroupInfo(MATCHER_15M_GROUP, SAMPLE_LAG_15M);
    },
  } as unknown as Redis;
}

describe("Worker stream_consumer_lag polling", () => {
  it("updates stream_consumer_lag for 1m and 15m groups and handles NOGROUP/errors gracefully", async () => {
    const metrics = createWorkerMetrics();
    const warnMessages: string[] = [];
    const capturingLog: WorkerLogger = {
      ...silentLog,
      warn: (_data, message) => {
        if (message !== undefined) warnMessages.push(message);
      },
    };

    await pollStreamConsumerLag(makeValidLagRedis(), metrics, capturingLog);
    const text = await metrics.registry.metrics();
    expect(text).toContain(`stream_consumer_lag{stream="${BARS_STREAM}",group="${MATCHER_GROUP}"} ${String(SAMPLE_LAG)}`);
    expect(text).toContain(`stream_consumer_lag{stream="${BARS_15M_STREAM}",group="${MATCHER_15M_GROUP}"} ${String(SAMPLE_LAG_15M)}`);

    const noGroupRedis = { xinfo: async () => { throw new Error("ERR no such key"); } } as unknown as Redis;
    await expect(pollStreamConsumerLag(noGroupRedis, metrics, capturingLog)).resolves.toBeUndefined();

    const brokenRedis = { xinfo: async () => { throw new Error("Connection is closed"); } } as unknown as Redis;
    await expect(pollStreamConsumerLag(brokenRedis, metrics, capturingLog)).resolves.toBeUndefined();
    expect(warnMessages.length).toBeGreaterThanOrEqual(1);
  });
});
