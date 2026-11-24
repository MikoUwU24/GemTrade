import { describe, expect, it } from "vitest";

import { passwordResetMail, verificationMail } from "./templates.js";

const APP_ORIGIN = "http://localhost:5173";
const TOKEN = "abc_DEF-123";
const TERMS_SENTENCE = "không phải khuyến nghị đầu tư";

describe("mail templates", () => {
  it("links the verification page and carries the BR-07 footer in text and HTML", () => {
    const mail = verificationMail(APP_ORIGIN, TOKEN);
    expect(mail.text).toContain(`${APP_ORIGIN}/verify-email?token=${TOKEN}`);
    expect(mail.html).toContain(`href="${APP_ORIGIN}/verify-email?token=${TOKEN}"`);
    expect(mail.text).toContain(TERMS_SENTENCE);
    expect(mail.html).toContain(TERMS_SENTENCE);
    expect(mail.text).toContain("24 giờ");
  });

  it("links the reset page with a one-hour validity note", () => {
    const mail = passwordResetMail(APP_ORIGIN, TOKEN);
    expect(mail.text).toContain(`${APP_ORIGIN}/reset-password?token=${TOKEN}`);
    expect(mail.text).toContain("1 giờ");
    expect(mail.html).toContain(TERMS_SENTENCE);
  });
});
