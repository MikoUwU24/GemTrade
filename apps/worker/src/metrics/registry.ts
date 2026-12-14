import type { Redis } from "ioredis";
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

import { BARS_15M_STREAM, BARS_STREAM, MATCHER_15M_GROUP, MATCHER_GROUP } from "../matcher/bar-stream.js";
import type { WorkerLogger } from "../publish.js";

const BUCKET_50MS = 0.05;
const BUCKET_100MS = 0.1;
const BUCKET_250MS = 0.25;
const BUCKET_500MS = 0.5;
const BUCKET_1S = 1;
const BUCKET_2_5S = 2.5;
const BUCKET_5S = 5;
const BUCKET_10S = 10;
const BUCKET_30S = 30;
const BUCKET_60S = 60;
const BUCKET_120S = 120;
const BUCKET_300S = 300;
const FIELD_PAIR_STEP = 2;

const EOD_JOB_BUCKETS = [
  BUCKET_50MS,
  BUCKET_100MS,
  BUCKET_250MS,
  BUCKET_500MS,
  BUCKET_1S,
  BUCKET_2_5S,
  BUCKET_5S,
  BUCKET_10S,
  BUCKET_30S,
  BUCKET_60S,
  BUCKET_120S,
  BUCKET_300S,
];

export interface WorkerMetrics {
  readonly registry: Registry;
  readonly notificationsSentTotal: Counter<"channel" | "result">;
  readonly eodJobDurationSeconds: Histogram<"job">;
  readonly streamConsumerLag: Gauge<"stream" | "group">;
}

/** Creates an isolated Prometheus registry and worker metric collectors. */
export function createWorkerMetrics(): WorkerMetrics {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });

  const notificationsSentTotal = new Counter({
    name: "notifications_sent_total",
    help: "Total number of notification delivery attempts by channel and result",
    labelNames: ["channel", "result"] as const,
    registers: [registry],
  });

  const eodJobDurationSeconds = new Histogram({
    name: "eod_job_duration_seconds",
    help: "Duration of internal EOD jobs in seconds",
    labelNames: ["job"] as const,
    buckets: EOD_JOB_BUCKETS,
    registers: [registry],
  });

  const streamConsumerLag = new Gauge({
    name: "stream_consumer_lag",
    help: "Number of un-delivered entries in the matcher Redis Stream consumer groups",
    labelNames: ["stream", "group"] as const,
    registers: [registry],
  });

  return {
    registry,
    notificationsSentTotal,
    eodJobDurationSeconds,
    streamConsumerLag,
  };
}

function readGroupLag(entry: unknown, groupName: string): number | null {
  if (!Array.isArray(entry)) return null;
  let name: unknown;
  let lag: unknown;
  for (let index = 0; index + 1 < entry.length; index += FIELD_PAIR_STEP) {
    const key = entry[index];
    if (key === "name") name = entry[index + 1];
    if (key === "lag") lag = entry[index + 1];
  }
  if (name !== groupName) return null;
  if (typeof lag === "number") {
    return Number.isFinite(lag) && lag >= 0 ? lag : null;
  }
  if (typeof lag === "string" && lag.trim() !== "") {
    const parsed = Number(lag);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function isMissingStreamOrGroupError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.message.includes("NOGROUP") || error.message.includes("no such key");
}

const MONITORED_STREAM_GROUPS = [
  { stream: BARS_STREAM, group: MATCHER_GROUP },
  { stream: BARS_15M_STREAM, group: MATCHER_15M_GROUP },
] as const;

async function pollSingleStreamGroupLag(
  redis: Pick<Redis, "xinfo">,
  metrics: WorkerMetrics,
  input: { readonly stream: string; readonly group: string; readonly log: WorkerLogger },
): Promise<void> {
  try {
    const reply: unknown = await redis.xinfo("GROUPS", input.stream);
    if (!Array.isArray(reply)) return;
    for (const entry of reply) {
      const lag = readGroupLag(entry, input.group);
      if (lag !== null) {
        metrics.streamConsumerLag.set({ stream: input.stream, group: input.group }, lag);
        return;
      }
    }
  } catch (error) {
    if (isMissingStreamOrGroupError(error)) {
      input.log.debug({ err: error, stream: input.stream, group: input.group }, "stream group not present yet for lag poll");
      return;
    }
    input.log.warn({ err: error, stream: input.stream, group: input.group }, "failed to poll stream consumer lag");
  }
}

/** Queries `XINFO GROUPS` for both matcher streams (`md:bars:1m` / `matcher` and `md:bars:15m` / `matcher15`). */
export async function pollStreamConsumerLag(
  redis: Pick<Redis, "xinfo">,
  metrics: WorkerMetrics,
  log: WorkerLogger,
): Promise<void> {
  for (const target of MONITORED_STREAM_GROUPS) {
    await pollSingleStreamGroupLag(redis, metrics, { ...target, log });
  }
}
