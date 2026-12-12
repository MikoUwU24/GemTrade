import { describe, expect, it } from "vitest";

import { formatVnDate, isoToVnLocal, vnLocalToIso } from "./vn-date";

describe("VN date helpers", () => {
  it("formats an instant as the VN calendar date dd/MM/yyyy", () => {
    expect(formatVnDate("2030-03-08T18:30:00.000Z")).toBe("09/03/2030");
  });

  it("converts a VN wall-clock datetime-local value to ISO UTC and back", () => {
    expect(vnLocalToIso("2030-03-10T08:30")).toBe("2030-03-10T01:30:00.000Z");
    expect(isoToVnLocal("2030-03-10T01:30:00.000Z")).toBe("2030-03-10T08:30");
    expect(vnLocalToIso("2030-03-10T08:30:15")).toBe("2030-03-10T01:30:15.000Z");
  });

  it("returns null for an empty or malformed local value", () => {
    expect(vnLocalToIso("")).toBeNull();
    expect(vnLocalToIso("10/03/2030 08:30")).toBeNull();
  });
});
