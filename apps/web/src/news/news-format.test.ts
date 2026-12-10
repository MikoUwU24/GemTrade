import { describe, expect, it } from "vitest";

import { formatNewsTime } from "./news-format";

const NOW = new Date("2030-03-08T10:45:00+07:00");

function vn(stamp: string): string {
  return new Date(`${stamp}+07:00`).toISOString();
}

describe("formatNewsTime (vi-VN, VN time)", () => {
  it("shows minutes, then hours within the same VN day", () => {
    expect(formatNewsTime(vn("2030-03-08T10:44:30"), NOW)).toBe("vừa xong");
    expect(formatNewsTime(vn("2030-03-08T10:35:00"), NOW)).toBe("10 phút trước");
    expect(formatNewsTime(vn("2030-03-08T08:30:00"), NOW)).toBe("2 giờ trước");
  });

  it("shows yesterday with the VN time, older items with the date", () => {
    expect(formatNewsTime(vn("2030-03-07T17:12:00"), NOW)).toBe("hôm qua 17:12");
    expect(formatNewsTime(vn("2030-03-05T09:00:00"), NOW)).toBe("05/03/2030");
  });
});
