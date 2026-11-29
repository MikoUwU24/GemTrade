import { createTransport } from "nodemailer";

import type { MailMessage, Mailer } from "./mailer.js";

export interface SmtpMailerOptions {
  /** e.g. smtp://127.0.0.1:1025 (Mailpit) */
  readonly smtpUrl: string;
  readonly from: string;
}

const CONNECTION_TIMEOUT_MS = 10_000;
const GREETING_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 20_000;

export function createSmtpMailer({ smtpUrl, from }: SmtpMailerOptions): Mailer {
  // Timeouts belong in the transport options; createTransport's second argument holds
  // message defaults, where they were silently ignored.
  const transport = createTransport({
    url: smtpUrl,
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
  return {
    async send(message: MailMessage): Promise<void> {
      await transport.sendMail({ from, ...message });
    },
  };
}
