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

  it("returns null for an empty, malformed, or calendar-overflow local value", () => {
    expect(vnLocalToIso("")).toBeNull();
    expect(vnLocalToIso("10/03/2030 08:30")).toBeNull();
    expect(vnLocalToIso("2027-02-30T08:30")).toBeNull();
  });

  it("handles America/New_York across the 2027-03-14 DST change", () => {
    const ny = "America/New_York";
    expect(formatVnDate("2027-03-15T03:59:00.000Z", ny)).toBe("14/03/2027");
    expect(formatVnDate("2027-03-15T04:01:00.000Z", ny)).toBe("15/03/2027");
    expect(vnLocalToIso("2027-03-14T01:59", ny)).toBe("2027-03-14T06:59:00.000Z");
    expect(vnLocalToIso("2027-03-14T03:01", ny)).toBe("2027-03-14T07:01:00.000Z");
    expect(isoToVnLocal("2027-03-14T06:59:00.000Z", ny)).toBe("2027-03-14T01:59");
    expect(isoToVnLocal("2027-03-14T07:01:00.000Z", ny)).toBe("2027-03-14T03:01");
  });
});
