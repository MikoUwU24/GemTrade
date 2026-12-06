import { describe, expect, it } from "vitest";

import { signUnsubscribe, verifyUnsubscribe } from "./index.js";

const SECRET = "test-notify-link-secret-with-at-least-32-chars";
const OTHER_SECRET = "other-notify-link-secret-with-at-least-32-chars";
const USER_ID = "11111111-1111-4111-8111-111111111111";

function flipCharAt(value: string, index: number): string {
  const current = value[index];
  const replacement = current === "a" ? "b" : "a";
  return `${value.slice(0, index)}${replacement}${value.slice(index + 1)}`;
}

describe("signUnsubscribe / verifyUnsubscribe", () => {
  it("round-trips a valid payload", () => {
    const token = signUnsubscribe(SECRET, { userId: USER_ID, category: "alerts" });
    expect(verifyUnsubscribe(SECRET, token)).toEqual({ userId: USER_ID, category: "alerts" });
  });

  it("rejects a token with any single character modified", () => {
    const token = signUnsubscribe(SECRET, { userId: USER_ID, category: "margin" });
    const dotIndex = token.indexOf(".");

    expect(verifyUnsubscribe(SECRET, flipCharAt(token, 0))).toBeNull();
    expect(verifyUnsubscribe(SECRET, flipCharAt(token, dotIndex + 1))).toBeNull();
    expect(verifyUnsubscribe(SECRET, flipCharAt(token, token.length - 1))).toBeNull();
  });

  it("rejects tokens signed with a different secret or malformed tokens", () => {
    const token = signUnsubscribe(SECRET, { userId: USER_ID, category: "orders" });
    expect(verifyUnsubscribe(OTHER_SECRET, token)).toBeNull();
    expect(verifyUnsubscribe(SECRET, "")).toBeNull();
    expect(verifyUnsubscribe(SECRET, "no-dot-separator")).toBeNull();
    expect(verifyUnsubscribe(SECRET, "a.b.c")).toBeNull();
  });
});
