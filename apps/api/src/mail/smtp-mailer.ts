import { createTransport } from "nodemailer";

import type { MailMessage, Mailer } from "./mailer.js";

export interface SmtpMailerOptions {
  /** e.g. smtp://localhost:1025 (Mailpit) */
  readonly smtpUrl: string;
  readonly from: string;
}

export function createSmtpMailer({ smtpUrl, from }: SmtpMailerOptions): Mailer {
  const transport = createTransport(smtpUrl);
  return {
    async send(message: MailMessage): Promise<void> {
      await transport.sendMail({ from, ...message });
    },
  };
}
