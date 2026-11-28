import { describe, expect, it } from "vitest";

import { loadWorkerConfig } from "./config.js";

const TEST_DB_URL = "postgres://u:p@localhost:5433/db";
const VALID_TOKEN_LEN = 32;
const SHORT_TOKEN_LEN = 31;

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
    });

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: TEST_DB_URL,
        WORKER_ROLES: "matcher,notifier",
      }),
    ).toThrow(/matcher, eod/);
  });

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
