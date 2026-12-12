import { describe, expect, it } from "vitest";

import { sessionMark } from "./overview.js";

const MARK_09_07 = 5;
const MARK_10_00 = 60;
const LAST_MARK = 345;

function vnTime(hhmm: string): Date {
  return new Date(`2030-03-08T${hhmm}:00+07:00`);
}

describe("sessionMark (F-22 volume spike, R8)", () => {
  it("counts minutes since 09:00 VN, rounded down to 5", () => {
    expect(sessionMark(vnTime("09:00"))).toBe(0);
    expect(sessionMark(vnTime("09:07"))).toBe(MARK_09_07);
    expect(sessionMark(vnTime("10:00"))).toBe(MARK_10_00);
    expect(sessionMark(vnTime("14:49"))).toBe(LAST_MARK);
  });

  it("is null outside the session", () => {
    expect(sessionMark(vnTime("08:59"))).toBeNull();
    expect(sessionMark(vnTime("14:50"))).toBeNull();
    expect(sessionMark(vnTime("20:00"))).toBeNull();
  });

  it("uses the supplied timeZone across the 2027-03-14 America/New_York DST change", () => {
    const ny = "America/New_York";
    // 09:07 EST on 2027-03-13 = 14:07Z; 09:07 EDT on 2027-03-14 = 13:07Z
    expect(sessionMark(new Date("2027-03-13T14:07:00Z"), ny)).toBe(MARK_09_07);
    expect(sessionMark(new Date("2027-03-14T13:07:00Z"), ny)).toBe(MARK_09_07);
    expect(sessionMark(new Date("2027-03-14T12:59:00Z"), ny)).toBeNull(); // 08:59 EDT
  });
});
