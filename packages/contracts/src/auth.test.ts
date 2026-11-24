import { describe, expect, it } from "vitest";

import {
  loginBodySchema,
  meSchema,
  PASSWORD_MIN_LENGTH,
  registerBodySchema,
  sessionInfoSchema,
} from "./auth.js";

const VALID_REGISTER = {
  email: "  Foo@Bar.com ",
  password: "correct-horse",
  nickname: "foobar",
  acceptTerms: true,
};
const USER_ID = "3f6c1c52-8a58-4a42-9c1e-2f4f0c1d9a11";

describe("registerBodySchema", () => {
  it("normalizes the email to trimmed lowercase", () => {
    expect(registerBodySchema.parse(VALID_REGISTER).email).toBe("foo@bar.com");
  });

  it("rejects a password one character short of the minimum", () => {
    const password = "x".repeat(PASSWORD_MIN_LENGTH - 1);
    expect(registerBodySchema.safeParse({ ...VALID_REGISTER, password }).success).toBe(false);
  });

  it("accepts a password of exactly the minimum length", () => {
    const password = "x".repeat(PASSWORD_MIN_LENGTH);
    expect(registerBodySchema.safeParse({ ...VALID_REGISTER, password }).success).toBe(true);
  });

  it("rejects acceptTerms false", () => {
    expect(registerBodySchema.safeParse({ ...VALID_REGISTER, acceptTerms: false }).success).toBe(
      false,
    );
  });

  it("rejects a 2 character nickname", () => {
    expect(registerBodySchema.safeParse({ ...VALID_REGISTER, nickname: "ab" }).success).toBe(
      false,
    );
  });

  it("rejects a malformed email", () => {
    expect(registerBodySchema.safeParse({ ...VALID_REGISTER, email: "nope" }).success).toBe(false);
  });
});

describe("loginBodySchema", () => {
  it("normalizes the email and keeps any non-empty password", () => {
    const parsed = loginBodySchema.parse({ email: " A@X.com", password: "short" });
    expect(parsed).toEqual({ email: "a@x.com", password: "short" });
  });
});

describe("meSchema and sessionInfoSchema", () => {
  it("parses a me payload", () => {
    const me = { id: USER_ID, email: "a@x.com", nickname: "abc", role: "user", emailVerified: true };
    expect(meSchema.parse(me)).toEqual(me);
  });

  it("parses a session info payload", () => {
    const info = {
      id: USER_ID,
      createdAt: "2026-12-21T00:00:00.000Z",
      lastSeenAt: "2026-12-21T00:00:00.000Z",
      userAgent: null,
      current: true,
    };
    expect(sessionInfoSchema.parse(info)).toEqual(info);
  });
});
