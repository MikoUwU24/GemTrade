import { describe, expect, it } from "vitest";

import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("defaults MARKET_CLOCK to live and rejects unknown values", () => {
    const base = { DATABASE_URL: "postgres://u:p@localhost:5433/db" };
    expect(loadConfig(base).marketClock).toBe("live");
    expect(loadConfig({ ...base, MARKET_CLOCK: "replay" }).marketClock).toBe("replay");
    expect(() => loadConfig({ ...base, MARKET_CLOCK: "bogus" })).toThrow(/live.*replay/);
  });
});
