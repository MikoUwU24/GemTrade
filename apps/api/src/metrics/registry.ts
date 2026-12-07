import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

const BUCKET_5MS = 0.005;
const BUCKET_10MS = 0.01;
const BUCKET_25MS = 0.025;
const BUCKET_50MS = 0.05;
const BUCKET_100MS = 0.1;
const BUCKET_250MS = 0.25;
const BUCKET_500MS = 0.5;
const BUCKET_1S = 1;
const BUCKET_2_5S = 2.5;
const BUCKET_5S = 5;
const BUCKET_10S = 10;

const HTTP_LATENCY_BUCKETS = [
  BUCKET_5MS,
  BUCKET_10MS,
  BUCKET_25MS,
  BUCKET_50MS,
  BUCKET_100MS,
  BUCKET_250MS,
  BUCKET_500MS,
  BUCKET_1S,
  BUCKET_2_5S,
  BUCKET_5S,
  BUCKET_10S,
];

export interface WsMetricsHooks {
  readonly onConnect: () => void;
  readonly onDisconnect: () => void;
  readonly onFrameSent: () => void;
}

export interface ApiMetrics {
  readonly registry: Registry;
  readonly httpRequestDurationSeconds: Histogram<"method" | "route" | "status">;
  readonly wsConnections: Gauge;
  readonly wsFramesSentTotal: Counter;
  readonly ws: WsMetricsHooks;
}

/** Creates an isolated Prometheus registry and API metric collectors. */
export function createApiMetrics(): ApiMetrics {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });

  const httpRequestDurationSeconds = new Histogram({
    name: "http_request_duration_seconds",
    help: "Duration of HTTP requests in seconds",
    labelNames: ["method", "route", "status"] as const,
    buckets: HTTP_LATENCY_BUCKETS,
    registers: [registry],
  });

  const wsConnections = new Gauge({
    name: "ws_connections",
    help: "Number of active WebSocket client connections",
    registers: [registry],
  });

  const wsFramesSentTotal = new Counter({
    name: "ws_frames_sent_total",
    help: "Total number of WebSocket frames sent to clients",
    registers: [registry],
  });

  return {
    registry,
    httpRequestDurationSeconds,
    wsConnections,
    wsFramesSentTotal,
    ws: {
      onConnect: () => wsConnections.inc(),
      onDisconnect: () => wsConnections.dec(),
      onFrameSent: () => wsFramesSentTotal.inc(),
    },
  };
}
