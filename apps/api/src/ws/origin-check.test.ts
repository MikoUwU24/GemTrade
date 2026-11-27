import { describe, expect, it } from "vitest";

import { isWsOriginAllowed } from "./origin-check.js";

const APP_ORIGIN = "http://localhost:5173";
const STRICT = { appOrigin: APP_ORIGIN, allowMissingOrigin: false };
const LENIENT = { appOrigin: APP_ORIGIN, allowMissingOrigin: true };

describe("isWsOriginAllowed (I-3)", () => {
  it("accepts only the exact app origin", () => {
    expect(isWsOriginAllowed({ origin: APP_ORIGIN, hasSessionCookie: true }, STRICT)).toBe(true);
    expect(isWsOriginAllowed({ origin: "http://evil.test", hasSessionCookie: false }, LENIENT)).toBe(false);
  });

  it("refuses a missing Origin by default", () => {
    expect(isWsOriginAllowed({ origin: undefined, hasSessionCookie: false }, STRICT)).toBe(false);
  });

  it("admits a missing Origin only when configured and no session cookie is sent", () => {
    expect(isWsOriginAllowed({ origin: undefined, hasSessionCookie: false }, LENIENT)).toBe(true);
    expect(isWsOriginAllowed({ origin: undefined, hasSessionCookie: true }, LENIENT)).toBe(false);
  });
});
