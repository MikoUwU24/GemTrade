import type { MailMessage } from "@gemtrade/mailer";

type MailContent = Omit<MailMessage, "to">;

// BR-07: every mail repeats the terms the user accepted at registration.
const TERMS_FOOTER =
  "GemTrade là công cụ học tập/giả lập, không phải khuyến nghị đầu tư và không giao dịch tiền thật.";

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(text: string): string {
  return text.replaceAll(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

function linkMail(parts: { subject: string; intro: string; link: string; validity: string }): MailContent {
  const text = [parts.intro, "", parts.link, "", parts.validity, "", "--", TERMS_FOOTER].join("\n");
  const link = escapeHtml(parts.link);
  const html = [
    `<p>${escapeHtml(parts.intro)}</p>`,
    `<p><a href="${link}">${link}</a></p>`,
    `<p>${escapeHtml(parts.validity)}</p>`,
    `<hr><p style="color:#666;font-size:12px">${escapeHtml(TERMS_FOOTER)}</p>`,
  ].join("\n");
  return { subject: parts.subject, text, html };
}

export function verificationMail(appOrigin: string, token: string): MailContent {
  return linkMail({
    subject: "Xác thực email tài khoản GemTrade",
    intro: "Chào bạn, hãy mở liên kết dưới đây để xác thực email cho tài khoản GemTrade.",
    link: `${appOrigin}/verify-email?token=${encodeURIComponent(token)}`,
    validity: "Liên kết có hiệu lực trong 24 giờ và chỉ dùng được một lần.",
  });
}

export function passwordResetMail(appOrigin: string, token: string): MailContent {
  return linkMail({
    subject: "Đặt lại mật khẩu GemTrade",
    intro:
      "Có yêu cầu đặt lại mật khẩu cho tài khoản GemTrade dùng email này. Nếu không phải bạn, hãy bỏ qua thư.",
    link: `${appOrigin}/reset-password?token=${encodeURIComponent(token)}`,
    validity: "Liên kết có hiệu lực trong 1 giờ và chỉ dùng được một lần.",
  });
}
