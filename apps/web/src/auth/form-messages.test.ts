import { describe, expect, it } from "vitest";
import { vietnameseIssueMessage } from "./form-messages";

const password = ["password"];

describe("vietnameseIssueMessage", () => {
  it("asks for a password when empty", () => {
    expect(vietnameseIssueMessage({ code: "too_small", path: password, minimum: 1 })).toBe("Hãy nhập mật khẩu");
  });

  it("explains the minimum length for a short password", () => {
    expect(vietnameseIssueMessage({ code: "too_small", path: password, minimum: 10 })).toMatch(/ít nhất 10/);
  });

  it("explains the maximum length for a too-long password", () => {
    expect(vietnameseIssueMessage({ code: "too_big", path: password, maximum: 128 })).toMatch(/tối đa 128/);
  });

  it("falls back to a generic message for other password issues", () => {
    expect(vietnameseIssueMessage({ code: "invalid_type", path: password })).toBe("Giá trị không hợp lệ");
  });
});
