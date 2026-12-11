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
});
