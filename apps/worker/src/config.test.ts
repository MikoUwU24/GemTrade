import { describe, expect, it } from "vitest";

import { loadWorkerConfig } from "./config.js";

describe("loadWorkerConfig", () => {
  it("loads defaults and rejects unknown roles", () => {
    const config = loadWorkerConfig({ DATABASE_URL: "postgres://u:p@localhost:5433/db" });
    expect(config).toEqual({
      databaseUrl: "postgres://u:p@localhost:5433/db",
      valkeyUrl: "redis://localhost:6380/0",
      marketClock: "live",
      roles: ["matcher"],
      consumer: "matcher-1",
    });

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@localhost:5433/db",
        WORKER_ROLES: "matcher,notifier",
      }),
    ).toThrow(/matcher/);
  });
});
