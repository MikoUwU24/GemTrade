import { describe, expect, it } from "vitest";

import { escapeCsvCell } from "./csv.js";

const SAMPLE_RATIO = 12.5;
const NEGATIVE_CHANGE = -0.25;
const NEGATIVE_QUANTITY = -5;

describe("escapeCsvCell", () => {
  it("escapes comma, quote, newline", () => {
    expect(escapeCsvCell('Ngân hàng, "lớn"\n')).toBe('"Ngân hàng, ""lớn""\n"');
    expect(escapeCsvCell("line1\r\nline2")).toBe('"line1\r\nline2"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("plain")).toBe("plain");
    expect(escapeCsvCell(SAMPLE_RATIO)).toBe("12.5");
    expect(escapeCsvCell(true)).toBe("true");
  });

  it("prefixes text that a spreadsheet would run as a formula", () => {
    expect(escapeCsvCell("=HYPERLINK(\"http://x\")")).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(escapeCsvCell("+1")).toBe("'+1");
    expect(escapeCsvCell("-cmd")).toBe("'-cmd");
    expect(escapeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(escapeCsvCell("\tTab")).toBe("'\tTab");
  });

  it("keeps negative numbers numeric but guards negative-looking text", () => {
    expect(escapeCsvCell(NEGATIVE_CHANGE)).toBe("-0.25");
    expect(escapeCsvCell(NEGATIVE_QUANTITY)).toBe("-5");
    expect(escapeCsvCell("-5")).toBe("'-5");
    expect(escapeCsvCell("=1+1")).toBe("'=1+1");
  });

  it("null is empty cell", () => {
    expect(escapeCsvCell(null)).toBe("");
  });
});
