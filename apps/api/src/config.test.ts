import { describe, expect, it } from "vitest";

import { loadConfig } from "./config.js";

const MIN_SECRET_LENGTH = 32;
const VALID_NOTIFY_LINK_SECRET = "x".repeat(MIN_SECRET_LENGTH);
const SHORT_NOTIFY_LINK_SECRET = "too-short-secret";

describe("loadConfig", () => {
  it("defaults MARKET_CLOCK to live and rejects unknown values", () => {
    const base = {
      DATABASE_URL: "postgres://u:p@localhost:5433/db",
      NOTIFY_LINK_SECRET: VALID_NOTIFY_LINK_SECRET,
    };
    expect(loadConfig(base).marketClock).toBe("live");
    expect(loadConfig({ ...base, MARKET_CLOCK: "replay" }).marketClock).toBe("replay");
    expect(() => loadConfig({ ...base, MARKET_CLOCK: "bogus" })).toThrow(/live.*replay/);
  });

  it("requires NOTIFY_LINK_SECRET of at least 32 characters", () => {
    const base = { DATABASE_URL: "postgres://u:p@localhost:5433/db" };
    expect(() => loadConfig(base)).toThrow(/NOTIFY_LINK_SECRET/);
    expect(() =>
      loadConfig({ ...base, NOTIFY_LINK_SECRET: SHORT_NOTIFY_LINK_SECRET }),
    ).toThrow(/NOTIFY_LINK_SECRET/);
    expect(loadConfig({ ...base, NOTIFY_LINK_SECRET: VALID_NOTIFY_LINK_SECRET }).notifyLinkSecret).toBe(
      VALID_NOTIFY_LINK_SECRET,
    );
  });

  it("requires VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT as a complete set (R14)", () => {
    const base = {
      DATABASE_URL: "postgres://u:p@localhost:5433/db",
      NOTIFY_LINK_SECRET: VALID_NOTIFY_LINK_SECRET,
    };
    expect(loadConfig(base).vapidPublicKey).toBeUndefined();

    expect(() => loadConfig({ ...base, VAPID_PUBLIC_KEY: "pub-key" })).toThrow(
      /VAPID_PRIVATE_KEY.*VAPID_SUBJECT/,
    );
    expect(() =>
      loadConfig({ ...base, VAPID_PUBLIC_KEY: "pub-key", VAPID_PRIVATE_KEY: "priv-key" }),
    ).toThrow(/VAPID_SUBJECT/);

    const full = loadConfig({
      ...base,
      VAPID_PUBLIC_KEY: "pub-key",
      VAPID_PRIVATE_KEY: "priv-key",
      VAPID_SUBJECT: "mailto:ops@gemtrade.local",
    });
    expect(full.vapidPublicKey).toBe("pub-key");
  });
});
