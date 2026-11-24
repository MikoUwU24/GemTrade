import { describe, expect, it } from "vitest";
import { safeNextPath } from "./safe-next";

describe("safeNextPath", () => {
  it.each([
    ["absolute URL", "https://evil.test"],
    ["protocol-relative", "//evil.test"],
    ["backslash host", "/\\evil.test"],
    ["encoded tab", "/%09/evil"],
    ["literal tab", "/\t/evil"],
    ["newline", "/\nfoo"],
    ["bad percent encoding", "/%E0%A4%A"],
    ["login loop", "/login?next=%2Faccount"],
    ["bare login", "/login"],
    ["undefined", undefined],
    ["empty", ""],
  ])("falls back to / for %s", (_name, next) => {
    expect(safeNextPath(next)).toBe("/");
  });

  it.each(["/account", "/symbol/FPT?tf=1W"])("keeps %s", (next) => {
    expect(safeNextPath(next)).toBe(next);
  });
});
