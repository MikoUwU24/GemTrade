import { describe, expect, it } from "vitest";

import { formatVndCompact } from "./format-vnd-compact";

describe("formatVndCompact (F-23)", () => {
  it.each([
    ["108930034550", "108,9 tỷ"],
    ["-72616176350", "-72,6 tỷ"],
    ["950000000", "950 tr"],
    ["12000000000", "12 tỷ"],
    ["-1250000", "-1,3 tr"],
    ["500000", "500.000"],
    ["0", "0"],
  ])("%s → %s", (value, text) => {
    expect(formatVndCompact(Number(value))).toBe(text);
  });
});
