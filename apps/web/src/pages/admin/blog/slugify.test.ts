import { BLOG_SLUG_MAX } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { slugify } from "./slugify";

describe("slugify (F-30)", () => {
  it.each([
    ["Nhận định thị trường tuần 1", "nhan-dinh-thi-truong-tuan-1"],
    ["  Đầu tư   cơ bản!! ", "dau-tu-co-ban"],
    ["Cập nhật — phiên bản 2.0", "cap-nhat-phien-ban-2-0"],
    ["ĐẠI HỘI cổ đông", "dai-hoi-co-dong"],
    ["!!!", ""],
  ])("%s → %s", (input, slug) => {
    expect(slugify(input)).toBe(slug);
  });

  it("never exceeds the 120-character slug limit and never ends with a hyphen", () => {
    const slug = slugify(`${"a".repeat(BLOG_SLUG_MAX - 1)} b`);
    expect(slug.length).toBeLessThanOrEqual(BLOG_SLUG_MAX);
    expect(slug.endsWith("-")).toBe(false);
  });
});
