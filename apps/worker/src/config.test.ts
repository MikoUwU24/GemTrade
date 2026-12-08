import { describe, expect, it } from "vitest";

import { loadWorkerConfig } from "./config.js";

const TEST_DB_URL = "postgres://u:p@localhost:5433/db";
const VALID_TOKEN_LEN = 32;
const SHORT_TOKEN_LEN = 31;
const CUSTOM_NOTIFIER_POLL_MS = 500;

describe("loadWorkerConfig", () => {
  it("loads defaults and rejects unknown roles", () => {
    const config = loadWorkerConfig({ DATABASE_URL: TEST_DB_URL });
    expect(config).toEqual({
      databaseUrl: TEST_DB_URL,
      valkeyUrl: "redis://localhost:6380/0",
      marketClock: "live",
      roles: ["matcher"],
      consumer: "matcher-1",
      jobs: null,
      notifier: null,
      metricsHost: "127.0.0.1",
      metricsPort: 9465,
    });

    const customMetricsPort = 19465;
    expect(
      loadWorkerConfig({ DATABASE_URL: TEST_DB_URL, METRICS_PORT: String(customMetricsPort) }).metricsPort,
    ).toBe(customMetricsPort);
    expect(() => loadWorkerConfig({ DATABASE_URL: TEST_DB_URL, METRICS_PORT: "0" })).toThrow(
      /Invalid worker environment/,
    );

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: TEST_DB_URL,
        WORKER_ROLES: "matcher,unknown",
      }),
    ).toThrow(/matcher, eod, notifier/);
  });
});

describe("loadWorkerConfig notifier role", () => {
  it("accepts notifier role with NOTIFY_LINK_SECRET and NOTIFIER_POLL_MS override", () => {
    expect(() =>
      loadWorkerConfig({ DATABASE_URL: TEST_DB_URL, WORKER_ROLES: "notifier" }),
    ).toThrow(/NOTIFY_LINK_SECRET/);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: TEST_DB_URL,
        WORKER_ROLES: "notifier",
        NOTIFY_LINK_SECRET: "s".repeat(SHORT_TOKEN_LEN),
      }),
    ).toThrow(/NOTIFY_LINK_SECRET/);

    const validSecret = "s".repeat(VALID_TOKEN_LEN);
    const config = loadWorkerConfig({
      DATABASE_URL: TEST_DB_URL,
      WORKER_ROLES: "matcher,notifier",
      NOTIFIER_POLL_MS: String(CUSTOM_NOTIFIER_POLL_MS),
      NOTIFY_LINK_SECRET: validSecret,
    });
    expect(config.roles).toEqual(["matcher", "notifier"]);
    expect(config.notifier).toEqual({
      pollMs: CUSTOM_NOTIFIER_POLL_MS,
      smtpUrl: "smtp://127.0.0.1:1025",
      mailFrom: "GemTrade <no-reply@gemtrade.local>",
      appOrigin: "http://localhost:5173",
      notifyLinkSecret: validSecret,
    });

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: TEST_DB_URL,
        WORKER_ROLES: "notifier",
        NOTIFY_LINK_SECRET: validSecret,
        NOTIFIER_POLL_MS: "0",
      }),
    ).toThrow(/Invalid worker environment/);
  });
});

describe("loadWorkerConfig eod role", () => {
  it("requires 32+ char INTERNAL_JOBS_TOKEN when eod role is enabled", () => {
    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: TEST_DB_URL,
        WORKER_ROLES: "matcher,eod",
      }),
    ).toThrow(/INTERNAL_JOBS_TOKEN/);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: TEST_DB_URL,
        WORKER_ROLES: "eod",
        INTERNAL_JOBS_TOKEN: "x".repeat(SHORT_TOKEN_LEN),
      }),
    ).toThrow(/INTERNAL_JOBS_TOKEN/);

    const config = loadWorkerConfig({
      DATABASE_URL: TEST_DB_URL,
      WORKER_ROLES: "matcher,eod",
      INTERNAL_JOBS_TOKEN: "x".repeat(VALID_TOKEN_LEN),
    });
    expect(config.roles).toEqual(["matcher", "eod"]);
    expect(config.jobs).toEqual({ host: "127.0.0.1", port: 8091, token: "x".repeat(VALID_TOKEN_LEN) });
  });
});

describe("loadWorkerConfig VAPID validation (R14)", () => {
  it("fails fast when only part of the VAPID env set is configured", () => {
    const base = {
      DATABASE_URL: TEST_DB_URL,
      WORKER_ROLES: "notifier",
      NOTIFY_LINK_SECRET: "s".repeat(VALID_TOKEN_LEN),
    };
    expect(loadWorkerConfig(base).notifier?.vapid).toBeUndefined();

    expect(() => loadWorkerConfig({ ...base, VAPID_PUBLIC_KEY: "pub-key" })).toThrow(
      /VAPID_PRIVATE_KEY.*VAPID_SUBJECT/,
    );
    expect(() =>
      loadWorkerConfig({ ...base, VAPID_PUBLIC_KEY: "pub-key", VAPID_PRIVATE_KEY: "priv-key" }),
    ).toThrow(/VAPID_SUBJECT/);

    const full = loadWorkerConfig({
      ...base,
      VAPID_PUBLIC_KEY: "pub-key",
      VAPID_PRIVATE_KEY: "priv-key",
      VAPID_SUBJECT: "mailto:ops@gemtrade.local",
    });
    expect(full.notifier?.vapid).toEqual({
      publicKey: "pub-key",
      privateKey: "priv-key",
      subject: "mailto:ops@gemtrade.local",
    });
  });
});

describe("loadWorkerConfig METRICS_PORT", () => {
  it("falls back to default 9465 when unset or blank and rejects invalid ports", () => {
    const base = { DATABASE_URL: TEST_DB_URL };
    const defaultPort = 9465;
    const customPort = 19465;
    expect(loadWorkerConfig(base).metricsPort).toBe(defaultPort);
    expect(loadWorkerConfig({ ...base, METRICS_PORT: "" }).metricsPort).toBe(defaultPort);
    expect(loadWorkerConfig({ ...base, METRICS_PORT: "  " }).metricsPort).toBe(defaultPort);
    expect(loadWorkerConfig({ ...base, METRICS_PORT: String(customPort) }).metricsPort).toBe(customPort);
    expect(() => loadWorkerConfig({ ...base, METRICS_PORT: "0" })).toThrow(/Invalid worker environment/);
    expect(loadWorkerConfig(base).metricsHost).toBe("127.0.0.1");
    expect(loadWorkerConfig({ ...base, METRICS_HOST: "" }).metricsHost).toBe("127.0.0.1");
    expect(loadWorkerConfig({ ...base, METRICS_HOST: "172.17.0.1" }).metricsHost).toBe("172.17.0.1");
  });
});
