import { describe, expect, it } from "vitest";

import { tokensMatch } from "./token.js";

const TOKEN_LEN = 32;

describe("tokensMatch", () => {
  it("returns true for equal tokens and false for different lengths or undefined", () => {
    const token = "a".repeat(TOKEN_LEN);
    expect(tokensMatch(token, token)).toBe(true);
    expect(tokensMatch(token, `${token}x`)).toBe(false);
    expect(tokensMatch(token, "b".repeat(TOKEN_LEN))).toBe(false);
    expect(tokensMatch(token, undefined)).toBe(false);
  });
});
