import type { DB } from "@gemtrade/db";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";

import { API_PREFIX, buildApp } from "../app.js";
import { guestOnlyAppDeps } from "../auth/test-support.js";
import { createApiMetrics } from "./registry.js";
import { startMetricsServer, type MetricsServerHandle } from "./server.js";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const DEFAULT_HOST = "127.0.0.1";
const SAMPLE_UUID = "00000000-0000-4000-8000-000000000001";
const APP_ORIGIN = "http://localhost:5173";
const POLL_MS = 10;
const WAIT_TIMEOUT_MS = 2_000;
const EXPECTED_WS_FRAMES = 2;

const unusedDatabase = {} as Kysely<DB>;
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop();
    if (close !== undefined) await close();
  }
});

function fakeRedisForGateway(): Redis {
  return {
    hgetall: async () => ({}),
    mget: async () => [],
  } as unknown as Redis;
}

async function waitUntil(predicate: () => Promise<boolean> | boolean): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error("Timed out waiting for condition");
}

describe("API metrics server", () => {
  it("binds metrics server strictly to 127.0.0.1, serves /metrics, and returns 404 on other paths", async () => {
    const metrics = createApiMetrics();
    const server: MetricsServerHandle = await startMetricsServer({ port: 0, registry: metrics.registry });
    closers.push(() => server.close());

    const address = server.server.address();
    expect(address).not.toBeNull();
    expect(typeof address).toBe("object");
    if (typeof address === "object" && address !== null) {
      expect(address.address).toBe(DEFAULT_HOST);
      expect(address.port).toBe(server.port);
    }

    const metricsResponse = await fetch(`http://${DEFAULT_HOST}:${String(server.port)}/metrics`);
    expect(metricsResponse.status).toBe(HTTP_OK);
    expect(metricsResponse.headers.get("content-type")).toContain("text/plain");
    const body = await metricsResponse.text();
    expect(body).toContain("http_request_duration_seconds");
    expect(body).toContain("ws_connections");
    expect(body).toContain("ws_frames_sent_total");

    const otherResponse = await fetch(`http://${DEFAULT_HOST}:${String(server.port)}/other`);
    expect(otherResponse.status).toBe(HTTP_NOT_FOUND);

    const postResponse = await fetch(`http://${DEFAULT_HOST}:${String(server.port)}/metrics`, { method: "POST" });
    expect(postResponse.status).toBe(HTTP_NOT_FOUND);
  });
});

describe("API HTTP request metrics", () => {
  it("records http_request_duration_seconds with route pattern (never raw UUID) and unmatched label", async () => {
    const metrics = createApiMetrics();
    const app = buildApp(guestOnlyAppDeps(unusedDatabase), {
      metrics,
      rateLimit: { enabled: false },
    });
    closers.push(() => app.close());

    const accountResponse = await app.inject({
      method: "GET",
      url: `${API_PREFIX}/accounts/${SAMPLE_UUID}`,
    });
    expect(accountResponse.statusCode).toBe(HTTP_UNAUTHORIZED);

    const missingResponse = await app.inject({
      method: "GET",
      url: `/nonexistent/${SAMPLE_UUID}`,
    });
    expect(missingResponse.statusCode).toBe(HTTP_NOT_FOUND);

    const output = await metrics.registry.metrics();
    expect(output).toContain(
      `http_request_duration_seconds_count{method="GET",route="${API_PREFIX}/accounts/:accountId",status="401"} 1`,
    );
    expect(output).toContain(
      'http_request_duration_seconds_count{method="GET",route="unmatched",status="404"} 1',
    );
    expect(output).not.toContain(SAMPLE_UUID);
  });

  it("returns 404 for GET /metrics on the public Fastify app", async () => {
    const metrics = createApiMetrics();
    const app = buildApp(guestOnlyAppDeps(unusedDatabase), {
      metrics,
      rateLimit: { enabled: false },
    });
    closers.push(() => app.close());

    const response = await app.inject({ method: "GET", url: "/metrics" });
    expect(response.statusCode).toBe(HTTP_NOT_FOUND);
  });
});

describe("API WebSocket metrics", () => {
  it("tracks ws_connections and ws_frames_sent_total across WebSocket connect, ping/pong, and close", async () => {
    const metrics = createApiMetrics();
    const deps = { ...guestOnlyAppDeps(unusedDatabase), redis: fakeRedisForGateway() };
    const app = buildApp(deps, {
      metrics,
      rateLimit: { enabled: false },
    });
    closers.push(() => app.close());

    const address = await app.listen({ port: 0, host: DEFAULT_HOST });
    const wsUrl = address.replace("http://", "ws://") + "/ws";

    const socket = new WebSocket(wsUrl, { headers: { origin: APP_ORIGIN } });
    const received: string[] = [];
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", (error) => reject(error));
      socket.on("message", (data) => received.push(String(data)));
    });

    await waitUntil(() => received.length >= 1);
    socket.send(JSON.stringify({ op: "ping" }));
    await waitUntil(() => received.length >= EXPECTED_WS_FRAMES);

    const openOutput = await metrics.registry.metrics();
    expect(openOutput).toContain("ws_connections 1");
    expect(openOutput).toContain(`ws_frames_sent_total ${String(EXPECTED_WS_FRAMES)}`);

    await new Promise<void>((resolve) => {
      socket.once("close", () => resolve());
      socket.close();
    });

    await waitUntil(async () => (await metrics.registry.metrics()).includes("ws_connections 0"));
  });
});
